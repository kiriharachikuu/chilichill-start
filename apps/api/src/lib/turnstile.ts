import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { prisma } from '../prisma';
import { requireUser } from '../plugins/auth';
import { needsLoginChallenge } from './login-lock';

const routes = new Map([
  ['/api/auth/register','register'], ['/api/auth/email-code','email'],
  ['/api/auth/forgot-password','email'], ['/api/auth/login','login'],
  ['/api/creator','creator'], ['/api/submissions','submission'],
  ['/api/submissions/:id/resubmit','submission'], ['/api/gallery/:id/comments','comment'],
]);
const key = 'turnstile';
const schema = z.object({
  enabled:z.boolean(), sitekey:z.string().trim().max(128), secret:z.string().trim().max(256),
  hostname:z.string().trim().toLowerCase().max(253),
  scenes:z.array(z.enum(['register','email','login','creator','submission','comment'])),
});
async function settings(){
  const row=await prisma.systemSetting.findUnique({where:{key}});
  return schema.parse(row ? JSON.parse(row.value) : {enabled:false,sitekey:'',secret:'',hostname:'ccspace.chikuu.top',scenes:[...new Set(routes.values())]});
}
function masked({secret,...config}:z.infer<typeof schema>){
  return {...config,configured:!!secret};
}

export async function verifyToken(token:string, action:string, config:z.infer<typeof schema>){
  const response=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{
    method:'POST',body:new URLSearchParams({secret:config.secret,response:token}),signal:AbortSignal.timeout(7000),
  });
  if(!response.ok) throw new Error('Siteverify unavailable');
  const result=await response.json() as {success:boolean;action:string;hostname:string};
  return result.success===true && result.action===action && result.hostname===config.hostname;
}

export function registerTurnstile(app:FastifyInstance){
  const admin={preHandler:[app.requireAdmin]};
  const path='/api/admin/settings/turnstile';
  app.get(path,admin,async()=>masked(await settings()));
  app.put(path,admin,async(req,reply)=>{
    const actor=requireUser(req);
    const next=schema.parse(req.body);
    if(!next.secret)next.secret=(await settings()).secret;
    if(next.enabled && (!next.secret || !next.sitekey || !/^[a-z0-9.-]+$/.test(next.hostname)))
      return reply.code(400).send({error:{message:'启用前请填写密钥和站点主机名'}});
    const value=JSON.stringify(next);
    await prisma.$transaction([
      prisma.systemSetting.upsert({where:{key},create:{key,value},update:{value}}),
      prisma.adminAuditLog.create({data:{actorId:actor.sub,actorNickname:actor.nickname??'',action:'settings.turnstile',targetType:'SystemSetting',targetId:key,detail:JSON.stringify(masked(next))}}),
    ]);
    return masked(next);
  });

  const comments=new Map<string,number[]>();
  const cleanup=setInterval(()=>{
    for(const [id,times] of comments)if((times.at(-1)??0)<Date.now()-60000)comments.delete(id);
  },60000);
  cleanup.unref();
  app.addHook('onClose',async()=>clearInterval(cleanup));
  async function guard(req:FastifyRequest,reply:FastifyReply){
    const action=routes.get(req.routeOptions.url??'');
    if(!action)return;
    const config=await settings();
    if(!config.enabled || !config.scenes.some(s=>s===action))return;
    if(action==='login'){
      const email=(req.body as {email?:unknown}|null)?.email;
      if(typeof email==='string' && !needsLoginChallenge(email))return;
    }
    if(action==='comment'){
      const id=requireUser(req).sub;
      const now=Date.now();
      const times=(comments.get(id)??[]).filter(t=>t>now-60000);
      comments.set(id,[...times.slice(-2),now]);
      if(times.length<3)return;
    }
    const token=req.headers['x-turnstile-token'];
    if(!token)return reply.header('Cache-Control','no-store').code(428).send({action,sitekey:config.sitekey});
    try{
      if(typeof token==='string' && token.length<=2048 && await verifyToken(token,action,config))return;
      return reply.code(403).send({error:{message:'人机验证未通过，请重新提交'}});
    }catch{
      return reply.code(503).send({error:{message:'人机验证服务暂不可用，请稍后重试'}});
    }
  }
  // Append after route authentication, before any business handler.
  app.addHook('onRoute',route=>{
    if(route.method!=='POST'||!routes.has(route.url))return;
    const before=route.preHandler;
    route.preHandler=[...(Array.isArray(before)?before:before?[before]:[]),guard];
  });
}
