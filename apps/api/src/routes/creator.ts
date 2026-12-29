import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { requireUser } from '../plugins/auth';
import { prisma } from '../prisma';

const text = (max:number) => z.string().trim().min(1).max(max);
const application = z.object({name:text(50),field:text(40),intro:text(500),work:text(500).url().regex(/^https:\/\//i),proof:text(1000)});
const decision = z.object({uid:z.coerce.number().int().positive(),action:z.enum(['grant','approve','reject','revoke']),version:text(80).optional(),value:text(200)});
const states = {grant:'已认证',approve:'已认证',reject:'已驳回',revoke:'已撤销'};

export function creatorRoutes(app:FastifyInstance){
  const me={preHandler:[app.authenticate]};
  const admin={preHandler:[app.requireAdmin]};
  app.get('/api/creator',me,async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    return {record:await prisma.creatorVerification.findUnique({where:{userId:requireUser(req).sub}})};
  });
  app.post('/api/creator',me,async(req,reply)=>{
    const userId=requireUser(req).sub;
    const data={materials:JSON.stringify(application.parse(req.body)),status:'待审核',title:'',reason:'',version:randomUUID()};
    const ok=await prisma.$transaction(async tx=>{
      const old=await tx.creatorVerification.findUnique({where:{userId}});
      if(old && !['已驳回','已撤销'].includes(old.status)) return false;
      await tx.creatorVerification.upsert({where:{userId},create:{userId,...data},update:data});
      return true;
    });
    return ok?{ok}:reply.code(409).send({error:{message:'已有进行中的申请或已通过认证，请勿重复提交'}});
  });
  app.get('/api/admin/creators',admin,async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const {page}=z.object({page:z.coerce.number().int().positive().default(1)}).parse(req.query);
    return prisma.creatorVerification.findMany({where:{status:{in:['待审核','已认证']}},include:{user:{select:{uid:true,nickname:true}}},orderBy:[{status:'desc'},{updatedAt:'desc'}],take:20,skip:(page-1)*20});
  });
  app.post('/api/admin/creators',admin,async(req,reply)=>{
    const actor=requireUser(req);
    const {uid,action,version,value}=decision.parse(req.body);
    const status=states[action];
    const verified=status==='已认证';
    if(verified && value.length>40) return reply.code(400).send({error:{message:'认证头衔最多 40 字'}});
    const error=await prisma.$transaction(async tx=>{
      const user=await tx.user.findUnique({where:{uid},select:{id:true,verification:true}});
      if(!user)return '用户不存在';
      const old=user.verification;
      if(action==='grant'?old && ['已认证','待审核'].includes(old.status):!old || old.version!==version || old.status!==(action==='revoke'?'已认证':'待审核'))return '状态已变化，请刷新后重试';
      const userId=user.id;
      const data={status,title:verified?value:'',reason:verified?'':value,version:randomUUID(),materials:action==='grant'?'':old?.materials??''};
      await tx.creatorVerification.upsert({where:{userId},create:{userId,...data},update:data});
      await tx.adminAuditLog.create({data:{actorId:actor.sub,actorNickname:actor.nickname??'',action:`creator.${action}`,targetType:'User',targetId:userId,detail:JSON.stringify({uid,status,title:data.title})}});
      await tx.notification.create({data:{userId,type:'CREATOR',title:`创作者认证${status}`,content:value,linkUrl:'/me/creator'}});
      return null;
    });
    return error?reply.code(409).send({error:{message:error}}):{ok:true};
  });
  app.get('/api/creator/titles',async req=>{
    const {uids}=z.object({uids:z.string().regex(/^\d{1,9}(,\d{1,9}){0,99}$/)}).parse(req.query);
    const rows=await prisma.user.findMany({where:{uid:{in:uids.split(',').map(Number)},verification:{is:{status:'已认证'}}},select:{uid:true,verification:{select:{title:true}}}});
    return Object.fromEntries(rows.map(r=>[r.uid,r.verification?.title]));
  });
}
