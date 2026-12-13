import type { Request, Response, NextFunction } from "express";
import { and, eq } from "drizzle-orm";
import { db } from "../db.js";
import { users } from "../../drizzle/schema.js";
import { readTyai, oldEntry, type TyaiIdentity } from "./tyai-assertion.js";
import { randomBytes } from "node:crypto";
import { hashPassword } from "./auth.js";
import { managementEvents } from './overview.js';

export const portalRequests = new WeakMap<Request, TyaiIdentity>();
const fields = {id:users.id,name:users.name,login:users.email,role:users.role,active:users.isActive};
const roles = new Set(["teacher","leader","observer"]);
const issue=(status:number,message:string)=>Object.assign(new Error(message),{status});
async function manage(claim:TyaiIdentity|null) {
  if(claim?.kind==="directory")return {accounts:await db.select(fields).from(users).orderBy(users.email)};
  if(claim?.kind!=="provision"||!roles.has(claim.role||""))throw issue(403,"需要平台授权");
  if(claim.phase==="disable"){
    const id=Number(claim.local);
    if(!Number.isSafeInteger(id)||id<=0||String(id)!==claim.local)throw issue(403,"缺少有效的绑定账号");
    await db.update(users).set({isActive:false}).where(eq(users.id,id));
    return {id:claim.local,disabled:true};
  }
  if(!claim.name)throw issue(403,"需要平台授权");
  const role=claim.role!;
  if(claim.local){
    const where=and(eq(users.id,Number(claim.local)),eq(users.isActive,true));
    const [row]=claim.phase==='apply'?await db.update(users).set({role}).where(where).returning(fields):await db.select(fields).from(users).where(where).limit(1);
    if(!row)throw issue(409,"旧账号不存在或已停用");
    return {id:String(row.id)};
  }
  const email="tyai:"+claim.sub;
  const [row]=await db.insert(users).values({email,name:claim.name,role,passwordHash:await hashPassword(randomBytes(36).toString("hex")),mustChangePassword:false})
    .onConflictDoNothing({target:users.email}).returning(fields);
  const identity=row??(await db.select(fields).from(users).where(eq(users.email,email)).limit(1))[0];
  if(!identity?.active)throw issue(409,"账号已停用");
  return {id:String(identity.id)};
}
export async function tyaiMiddleware(req:Request,res:Response,next:NextFunction) {
  try{
    const claim=readTyai(req.headers["x-tyai-identity"],"compass",req.method,req.originalUrl);
    if(req.path==="/api/tyai/identities"){res.json(await manage(claim));return;}
    if(req.path==="/api/tyai/overview"){
      if(req.method!=="GET"||claim?.kind!=="user"||!claim.sid||!claim.overview||claim.role!=="leader"||!claim.local)throw issue(403,"需要管理总览权限");
      const [viewer]=await db.select({id:users.id}).from(users).where(and(eq(users.id,Number(claim.local)),eq(users.isActive,true))).limit(1);
      if(!viewer)throw issue(403,"站内账号不可用");
      res.set("Cache-Control","private, no-store").json(await managementEvents(claim.overview));
      return;
    }
    if(claim){
      if(claim.kind!=="user"||!claim.local||!claim.sid||!roles.has(claim.role||""))throw issue(403,"模块未授权");
      if(req.path==="/api/auth/login")throw issue(403,"请在 TYAI 登录");
      portalRequests.set(req,claim);
    }else if(process.env.TYAI_ONLY==="1"&&req.path!=="/api/health"){
      if(req.method==="GET"&&!req.path.startsWith("/api/")){res.redirect(302,oldEntry("compass",req.originalUrl));return;}
      throw issue(401,"请通过 TYAI 登录");
    }
    next();
  }catch(error){
    const e=error as Error&{status?:number};
    res.status(e.status||500).json({error:e.status?e.message:"账号服务暂不可用"});
  }
}
