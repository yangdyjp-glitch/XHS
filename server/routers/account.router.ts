import { z } from "zod";
import { and, eq, inArray } from "drizzle-orm";
import { protectedProcedure, leaderProcedure, router } from "../_core/trpc.js";
import { db } from "../db.js";
import { changed, operation, tracked } from "../_core/activity.js";
import { accounts, users, topics, notes } from "../../drizzle/schema.js";
import { getAccessibleAccountIds } from "../accountAccess.js";

async function assertAssignableOwner(ownerId: number) {
  const [owner] = await db
    .select({ role: users.role, isActive: users.isActive })
    .from(users)
    .where(eq(users.id, ownerId))
    .limit(1);
  if (!owner || !owner.isActive || owner.role === "observer") {
    throw new Error("账号负责人必须是启用中的老师或负责人");
  }
}

export const accountRouter = router({
  // Returns accounts owned by the current user (for teacher account selection)
  listByOwner: protectedProcedure.query(async ({ ctx }) => {
    return db
      .select({
        id: accounts.id,
        accountName: accounts.accountName,
        mainColor: accounts.mainColor,
        weeklyTarget: accounts.weeklyTarget,
        status: accounts.status,
      })
      .from(accounts)
      .where(and(eq(accounts.ownerId, ctx.user.id), eq(accounts.status, "active")))
      .orderBy(accounts.createdAt);
  }),

  // Business selectors only expose active accounts. Paused/archived accounts remain in `list` for administration.
  listActive: protectedProcedure.query(async ({ ctx }) => {
    const accessibleIds = await getAccessibleAccountIds(ctx.user);
    if (accessibleIds.length === 0) return [];
    return db
      .select({
        id: accounts.id,
        accountName: accounts.accountName,
        ownerId: accounts.ownerId,
        ownerName: users.name,
        layer: accounts.layer,
        mainColor: accounts.mainColor,
        xhsAccountUrl: accounts.xhsAccountUrl,
        weeklyTarget: accounts.weeklyTarget,
        status: accounts.status,
        createdAt: accounts.createdAt,
      })
      .from(accounts)
      .leftJoin(users, eq(accounts.ownerId, users.id))
      .where(and(eq(accounts.status, "active"), inArray(accounts.id, accessibleIds)))
      .orderBy(accounts.createdAt);
  }),

  list: leaderProcedure.query(async () => {
    return db
      .select({
        id: accounts.id,
        accountName: accounts.accountName,
        ownerId: accounts.ownerId,
        ownerName: users.name,
        layer: accounts.layer,
        mainColor: accounts.mainColor,
        xhsAccountUrl: accounts.xhsAccountUrl,
        weeklyTarget: accounts.weeklyTarget,
        status: accounts.status,
        createdAt: accounts.createdAt,
      })
      .from(accounts)
      .leftJoin(users, eq(accounts.ownerId, users.id))
      .orderBy(accounts.createdAt);
  }),

  create: leaderProcedure
    .input(
      z.object({
        accountName: z.string().min(1),
        ownerId: z.number(),
        layer: z.enum(["upstream", "midstream", "closer"]),
        mainColor: z.string().optional(),
        xhsAccountUrl: z.string().optional(),
        weeklyTarget: z.number().min(1).default(3),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertAssignableOwner(input.ownerId);
      const [account] = await tracked(ctx.user.id, "新增运营账号", tx =>
        tx.insert(accounts).values(input).returning(), row => operation(row, row.accountName));
      return account;
    }),

  update: leaderProcedure
    .input(
      z.object({
        id: z.number(),
        accountName: z.string().min(1).optional(),
        ownerId: z.number().optional(),
        layer: z.enum(["upstream", "midstream", "closer"]).optional(),
        mainColor: z.string().optional(),
        xhsAccountUrl: z.string().optional(),
        weeklyTarget: z.number().min(1).optional(),
        status: z.enum(["active", "paused", "archived"]).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...updates } = input;
      if (updates.ownerId !== undefined) await assertAssignableOwner(updates.ownerId);
      await tracked(ctx.user.id, "修改运营账号", tx => tx
        .update(accounts)
        .set({ ...updates, updatedAt: new Date() })
        .where(and(eq(accounts.id, id), changed(accounts, updates))).returning(), row => operation(row, row.accountName));
      return { success: true };
    }),

  delete: leaderProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const relatedTopics = await db.select({ id: topics.id }).from(topics).where(eq(topics.accountId, input.id));
      if (relatedTopics.length > 0) {
        throw new Error(`该账号有 ${relatedTopics.length} 个关联选题，请先删除关联选题`);
      }
      const relatedNotes = await db.select({ id: notes.id }).from(notes).where(eq(notes.accountId, input.id));
      if (relatedNotes.length > 0) {
        throw new Error(`该账号有 ${relatedNotes.length} 篇关联笔记，请先删除关联笔记`);
      }

      try {
        await tracked(ctx.user.id, "删除运营账号", tx => tx.delete(accounts)
          .where(eq(accounts.id, input.id)).returning(), row => operation(row, row.accountName));
        return { success: true };
      } catch (e: any) {
        const code = e.code || e.cause?.code;
        if (code === "23503" || e.message?.includes("foreign key") || e.message?.includes("violates")) {
          throw new Error("该账号有关联数据，无法删除");
        }
        throw e;
      }
    }),
});
