import { z } from "zod";
import { eq, desc } from "drizzle-orm";
import { protectedProcedure, router } from "../_core/trpc.js";
import { db } from "../db.js";
import { operation, tracked } from "../_core/activity.js";
import { comments, users } from "../../drizzle/schema.js";

export const commentRouter = router({
  listByTopic: protectedProcedure
    .input(z.object({ topicId: z.number() }))
    .query(async ({ input }) => {
      return db
        .select({
          id: comments.id,
          topicId: comments.topicId,
          authorId: comments.authorId,
          authorName: users.name,
          content: comments.content,
          createdAt: comments.createdAt,
        })
        .from(comments)
        .leftJoin(users, eq(comments.authorId, users.id))
        .where(eq(comments.topicId, input.topicId))
        .orderBy(desc(comments.createdAt));
    }),

  create: protectedProcedure
    .input(
      z.object({
        topicId: z.number(),
        content: z.string().min(1),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const [comment] = await tracked(ctx.user.id, "新增选题评论", tx => tx
        .insert(comments)
        .values({
          topicId: input.topicId,
          authorId: ctx.user.id,
          content: input.content,
        })
        .returning(), row => operation(row, "选题 #" + row.topicId));
      return comment;
    }),
});
