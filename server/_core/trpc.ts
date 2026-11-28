import { initTRPC, TRPCError } from "@trpc/server";
import type { Request, Response } from "express";
import { clearTokenCookie, getTokenFromRequest, verifyToken } from "./auth.js";
import { db } from "../db.js";
import { users } from "../../drizzle/schema.js";
import { eq } from "drizzle-orm";
import { portalRequests } from "./tyai.js";

export interface Context {
  req: Request;
  res: Response;
  user: {
    id: number;
    email: string;
    role: string;
    name: string;
    mustChangePassword: boolean;
  } | null;
  // 当处于负责人代理登录状态时，记录发起代理的原负责人（用于横幅与审计）
  impersonator?: { id: number; name: string } | null;
}

export async function createContext(req: Request, res: Response): Promise<Context> {
  const token = getTokenFromRequest(req);
  const portal = portalRequests.get(req);
  const native = token ? await verifyToken(token) : null;
  if (!portal && (!native || native.tyaiSid)) return { req, res, user: null };
  const impersonating = portal
    ? native?.impersonatorId === Number(portal.local) && native.tyaiSid === portal.sid && portal.role === "leader"
    : !!native?.impersonatorId;
  const userId = portal && !impersonating ? Number(portal.local) : native!.userId;

  const [user] = await db
    .select({
      id: users.id,
      email: users.email,
      role: users.role,
      name: users.name,
      mustChangePassword: users.mustChangePassword,
      isActive: users.isActive,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!user?.isActive) {
    if (portal && impersonating) {
      clearTokenCookie(res);
      delete req.cookies.compass_token;
      return createContext(req,res);
    }
    return { req, res, user: null };
  }
  if (portal && !impersonating) { user.role = portal.role!; user.mustChangePassword = false; }

  // 代理登录：令牌里带 impersonatorId 时，载入原负责人信息以供横幅展示
  let impersonator: Context["impersonator"] = null;
  if (impersonating && native?.impersonatorId) {
    const [imp] = await db
      .select({ id: users.id, name: users.name, active: users.isActive, role: users.role })
      .from(users)
      .where(eq(users.id, native.impersonatorId))
      .limit(1);
    if (!imp?.active || imp.role!=="leader") return {req,res,user:null};
    impersonator = {id:imp.id,name:imp.name};
  }

  return { req, res, user: user as Context["user"], impersonator };
}

export async function verifyUploadAuth(req: Request, res: Response) {
  const {user}=await createContext(req,res);
  return user ? {userId:user.id,role:user.role} : null;
}

const t = initTRPC.context<Context>().create();

const OBSERVER_ALLOWED_PATHS = new Set([
  "auth.me",
  "auth.changePassword",
  "auth.stopImpersonating",
  "account.listActive",
  "note.listManaged",
  "note.listWithMetrics",
  "dashboard.overview",
  "dashboard.rankings",
]);

export const router = t.router;
export const publicProcedure = t.procedure.use(({ctx,path,next})=>{
  if(portalRequests.has(ctx.req)&&["auth.login","auth.logout","auth.createUser","auth.deleteUser","auth.changePassword","auth.resetPassword"].includes(path))
    throw new TRPCError({code:"FORBIDDEN",message:"请在 TYAI 管理账号和密码"});
  return next();
});

export const protectedProcedure = publicProcedure.use(async ({ ctx, next, path }) => {
  if (!ctx.user) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "请先登录" });
  }
  if (ctx.user.role === "observer" && !OBSERVER_ALLOWED_PATHS.has(path)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "观察者仅可查看已分配账号的日历、数据情况和矩阵总览" });
  }
  return next({ ctx: { ...ctx, user: ctx.user } });
});

export const leaderProcedure = protectedProcedure.use(async ({ ctx, next }) => {
  if (ctx.user.role !== "leader") {
    throw new TRPCError({ code: "FORBIDDEN", message: "仅负责人可执行此操作" });
  }
  return next({ ctx });
});
