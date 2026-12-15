import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { protectedProcedure, leaderProcedure, router } from "../_core/trpc.js";
import { db } from "../db.js";
import { changed, operation, tracked } from "../_core/activity.js";
import { columns } from "../../drizzle/schema.js";

export const columnRouter = router({
  list: protectedProcedure
    .input(z.object({ accountId: z.number().optional() }).optional())
    .query(async ({ input }) => {
      if (input?.accountId) {
        return db
          .select()
          .from(columns)
          .where(eq(columns.accountId, input.accountId))
          .orderBy(columns.createdAt);
      }
      return db.select().from(columns).orderBy(columns.createdAt);
    }),

  create: leaderProcedure
    .input(
      z.object({
        name: z.string().min(1),
        accountId: z.number(),
        description: z.string().optional(),
        targetUserType: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const [col] = await tracked(ctx.user.id, "新建栏目", tx =>
        tx.insert(columns).values(input).returning(), row => operation(row, row.name));
      return col;
    }),

  update: leaderProcedure
    .input(
      z.object({
        id: z.number(),
        name: z.string().min(1).optional(),
        description: z.string().optional(),
        targetUserType: z.string().optional(),
        status: z.enum(["active", "paused", "archived"]).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...updates } = input;
      await tracked(ctx.user.id, "修改栏目", tx => tx.update(columns)
        .set(updates).where(and(eq(columns.id, id), changed(columns, updates))).returning(), row => operation(row, row.name));
      return { success: true };
    }),
});
