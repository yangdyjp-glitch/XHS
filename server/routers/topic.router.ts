import { z } from "zod";
import { eq, and, or, ilike, inArray, desc, isNull, isNotNull, sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { protectedProcedure, leaderProcedure, router } from "../_core/trpc.js";
import { db } from "../db.js";
import { changed, operation, tracked, postRef, record } from "../_core/activity.js";
import { topics, accounts, users, notes, metricSnapshots, comments } from "../../drizzle/schema.js";
import { PRESET_TOPIC_TYPES, isValidXhsNoteUrl, XHS_URL_HINT } from "../../shared/enums.js";
import { extractNoteUrl } from "../../shared/url.js";
import { suggestTitle as aiSuggestTitle } from "../services/ai.service.js";

function rejectRetiredPublishingWorkflow(message: string): void {
  throw new TRPCError({ code: "BAD_REQUEST", message });
}

export const topicRouter = router({
  list: protectedProcedure
    .input(
      z.object({
        accountId: z.number().optional(),
        accountIds: z.array(z.number()).optional(),
        status: z.string().optional(),
        search: z.string().optional(),
      }).optional()
    )
    .query(async ({ ctx, input }) => {
      const conditions = [];

      // Feature 1: Exclude soft-deleted topics
      conditions.push(isNull(topics.deletedAt));

      if (ctx.user.role === "teacher" || ctx.user.role === "editor") {
        const ownAccounts = await db
          .select({ id: accounts.id })
          .from(accounts)
          .where(eq(accounts.ownerId, ctx.user.id));
        const ownIds = ownAccounts.map((a) => a.id);
        if (ownIds.length > 0) {
          conditions.push(inArray(topics.accountId, ownIds));
        } else {
          return [];
        }
      }

      if (input?.accountId) conditions.push(eq(topics.accountId, input.accountId));
      if (input?.accountIds && input.accountIds.length > 0) conditions.push(inArray(topics.accountId, input.accountIds));
      if (input?.status) conditions.push(eq(topics.status, input.status));
      if (input?.search) {
        const pattern = `%${input.search}%`;
        conditions.push(
          or(
            ilike(topics.title, pattern),
            ilike(topics.topicType, pattern),
            sql`array_to_string(${topics.keywords}, ',') ILIKE ${pattern}`
          )!
        );
      }

      return db
        .select({
          id: topics.id,
          title: topics.title,
          accountId: topics.accountId,
          accountName: accounts.accountName,
          accountColor: accounts.mainColor,
          creatorId: topics.creatorId,
          creatorName: users.name,
          topicType: topics.topicType,
          keywords: topics.keywords,
          status: topics.status,
          plannedPublishDate: topics.plannedPublishDate,
          priority: topics.priority,
          createdAt: topics.createdAt,
          updatedAt: topics.updatedAt,
        })
        .from(topics)
        .leftJoin(accounts, eq(topics.accountId, accounts.id))
        .leftJoin(users, eq(topics.creatorId, users.id))
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(topics.updatedAt));
    }),

  // Feature 1: List soft-deleted topics (trash)
  listDeleted: protectedProcedure.query(async ({ ctx }) => {
    const conditions = [isNotNull(topics.deletedAt)];

    if (ctx.user.role === "teacher" || ctx.user.role === "editor") {
      const ownAccounts = await db
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.ownerId, ctx.user.id));
      const ownIds = ownAccounts.map((a) => a.id);
      if (ownIds.length > 0) {
        conditions.push(inArray(topics.accountId, ownIds));
      } else {
        return [];
      }
    }

    return db
      .select({
        id: topics.id,
        title: topics.title,
        accountName: accounts.accountName,
        accountColor: accounts.mainColor,
        creatorName: users.name,
        topicType: topics.topicType,
        status: topics.status,
        deletedAt: topics.deletedAt,
        createdAt: topics.createdAt,
      })
      .from(topics)
      .leftJoin(accounts, eq(topics.accountId, accounts.id))
      .leftJoin(users, eq(topics.creatorId, users.id))
      .where(and(...conditions))
      .orderBy(desc(topics.deletedAt));
  }),

  // Feature 1: Restore from trash
  restore: protectedProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const [topic] = await db.select().from(topics).where(eq(topics.id, input.id)).limit(1);
      if (!topic) throw new TRPCError({ code: "NOT_FOUND", message: "选题不存在" });
      if (!topic.deletedAt) throw new TRPCError({ code: "BAD_REQUEST", message: "该选题未在回收箱中" });

      if (ctx.user.role !== "leader" && topic.creatorId !== ctx.user.id) {
        throw new TRPCError({ code: "FORBIDDEN", message: "没有权限恢复" });
      }

      await tracked(ctx.user.id, "恢复选题", tx => tx.update(topics)
        .set({ deletedAt: null, updatedAt: new Date() })
        .where(and(eq(topics.id, input.id), isNotNull(topics.deletedAt))).returning(), row => operation(row, row.title));
      return { success: true };
    }),

  // Feature 1: Permanent delete (leader only)
  permanentDelete: leaderProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const [topic] = await db.select().from(topics).where(eq(topics.id, input.id)).limit(1);
      if (!topic) throw new TRPCError({ code: "NOT_FOUND", message: "选题不存在" });

      await tracked(ctx.user.id, "永久删除选题", async tx => {
        const related = tx.select({ id:notes.id }).from(notes).where(eq(notes.topicId, input.id));
        await tx.delete(metricSnapshots).where(inArray(metricSnapshots.noteId, related));
        const removed = await tx.delete(notes).where(eq(notes.topicId, input.id))
          .returning({id:notes.id,accountId:notes.accountId,finalTitle:notes.finalTitle});
        for (const row of removed) await record(tx, ctx.user.id, "随选题删除帖子", postRef(row));
        await tx.delete(comments).where(eq(comments.topicId, input.id));
        return tx.delete(topics).where(eq(topics.id, input.id)).returning();
      }, row => operation(row, row.title));
      return { success: true };
    }),

  getById: protectedProcedure
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const [topic] = await db
        .select({
          id: topics.id,
          title: topics.title,
          accountId: topics.accountId,
          accountName: accounts.accountName,
          accountColor: accounts.mainColor,
          creatorId: topics.creatorId,
          creatorName: users.name,
          topicType: topics.topicType,
          keywords: topics.keywords,
          status: topics.status,
          plannedPublishDate: topics.plannedPublishDate,
          priority: topics.priority,
          deletedAt: topics.deletedAt,
          createdAt: topics.createdAt,
          updatedAt: topics.updatedAt,
        })
        .from(topics)
        .leftJoin(accounts, eq(topics.accountId, accounts.id))
        .leftJoin(users, eq(topics.creatorId, users.id))
        .where(eq(topics.id, input.id))
        .limit(1);

      if (!topic) throw new TRPCError({ code: "NOT_FOUND", message: "选题不存在" });
      return topic;
    }),

  // 老师创建选题，绑定选定的账号
  create: protectedProcedure
    .input(
      z.object({
        title: z.string().min(1, "标题不能为空"),
        plannedPublishDate: z.string().min(1, "计划发布时间不能为空"),
        topicType: z.string().min(1, "类型不能为空"),
        keywords: z.array(z.string()).optional(),
        priority: z.string().optional(),
        accountId: z.number().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      rejectRetiredPublishingWorkflow("选题库仅作为知识参考，请到帖子管理直接上传小红书链接");
      let accountId = input.accountId;

      if (!accountId) {
        const [account] = await db
          .select({ id: accounts.id })
          .from(accounts)
          .where(eq(accounts.ownerId, ctx.user.id))
          .limit(1);

        if (!account) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "你还没有关联的账号，请联系管理员" });
        }
        accountId = account.id;
      } else {
        const [account] = await db
          .select({ id: accounts.id })
          .from(accounts)
          .where(and(eq(accounts.id, accountId), eq(accounts.ownerId, ctx.user.id)))
          .limit(1);

        if (!account) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "无权操作此账号" });
        }
      }

      const [topic] = await db
        .insert(topics)
        .values({
          title: input.title,
          accountId,
          creatorId: ctx.user.id,
          topicType: input.topicType,
          keywords: input.keywords || [],
          plannedPublishDate: input.plannedPublishDate,
          priority: input.priority || "normal",
          status: ctx.user.role === "editor" ? "writing" : "pending_review",
        })
        .returning();

      return topic;
    }),

  // Feature 5: Leaders and editors can edit title of "writing" topics (no re-approval needed)
  update: protectedProcedure
    .input(
      z.object({
        id: z.number(),
        title: z.string().min(1).optional(),
        topicType: z.string().optional(),
        keywords: z.array(z.string()).optional(),
        plannedPublishDate: z.string().nullable().optional(),
        priority: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...updates } = input;
      const [topic] = await db.select().from(topics).where(eq(topics.id, id)).limit(1);
      if (!topic) throw new TRPCError({ code: "NOT_FOUND", message: "选题不存在" });

      const save = () => tracked(ctx.user.id, "修改选题", tx => tx.update(topics)
        .set({ ...updates, updatedAt: new Date() }).where(and(eq(topics.id, id), changed(topics, updates))).returning(),
        row => operation(row, row.title));
      // Leaders can always edit
      if (ctx.user.role === "leader") {
        await save();
        return { success: true };
      }

      // Editors can edit title of "writing" or "published" topics even if not creator
      if (ctx.user.role === "editor" && (topic.status === "writing" || topic.status === "published") && input.title && Object.keys(updates).length === 1) {
        await save();
        return { success: true };
      }

      // Teachers/editors can edit their own topics
      if ((ctx.user.role === "teacher" || ctx.user.role === "editor") && topic.creatorId !== ctx.user.id) {
        throw new TRPCError({ code: "FORBIDDEN", message: "只能编辑自己创建的选题" });
      }

      if (
        (topic.status === "pending_review" || topic.status === "writing") &&
        updates.plannedPublishDate !== undefined &&
        !updates.plannedPublishDate
      ) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "待审批/写作中的选题必须填写计划发布时间" });
      }

      await save();
      return { success: true };
    }),

  // 修改计划发布时间：编辑/负责人任意状态直接改；老师在「已通过/写作中」修改则退回待审批
  updatePlannedDate: protectedProcedure
    .input(
      z.object({
        id: z.number(),
        plannedPublishDate: z.string().min(1, "请填写计划发布时间"),
      })
    )
    .mutation(async ({ ctx, input }) => {
      rejectRetiredPublishingWorkflow("发布计划已取消，真实发布时间由小红书后台同步");
      const [topic] = await db.select().from(topics).where(eq(topics.id, input.id)).limit(1);
      if (!topic) throw new TRPCError({ code: "NOT_FOUND", message: "选题不存在" });

      const set: Record<string, unknown> = {
        plannedPublishDate: input.plannedPublishDate,
        updatedAt: new Date(),
      };
      let revertedToReview = false;

      // 老师修改「已通过」或「写作中」的选题 → 退回「待审批」重新审批
      // 编辑 / 负责人：任意状态直接改，状态不变
      // 老师在「待审批 / 已发布」：直接改，状态不变
      if (ctx.user.role === "teacher" && (topic.status === "approved" || topic.status === "writing")) {
        set.status = "pending_review";
        revertedToReview = true;
      }

      await db.update(topics).set(set).where(eq(topics.id, input.id));
      return { success: true, revertedToReview };
    }),

  // 新建选题时，根据全局方法论对原始标题给出 AI 修改意见 + 改写候选
  suggestTitle: protectedProcedure
    .input(
      z.object({
        title: z.string().min(1, "请先填写标题"),
        topicType: z.string().optional(),
        keywords: z.array(z.string()).optional(),
      })
    )
    .mutation(async ({ input }) => {
      const { result } = await aiSuggestTitle({
        title: input.title.trim(),
        topicType: input.topicType?.trim() || undefined,
        keywords: input.keywords,
      });
      return result;
    }),

  updateStatus: protectedProcedure
    .input(z.object({
      id: z.number(),
      newStatus: z.string(),
    }))
    .mutation(async ({ ctx, input }) => {
      rejectRetiredPublishingWorkflow("审批流程已取消，请到帖子管理直接上传小红书链接");
      const [topic] = await db.select().from(topics).where(eq(topics.id, input.id)).limit(1);
      if (!topic) throw new TRPCError({ code: "NOT_FOUND", message: "选题不存在" });

      const rules: Record<string, { to: string; by: string }[]> = {
        pending_review: [
          { to: "approved", by: "leader" },
        ],
        approved: [{ to: "writing", by: "teacher" }],
        writing: [{ to: "published", by: "teacher" }],
      };

      const allowed = rules[topic.status];
      if (!allowed) throw new TRPCError({ code: "BAD_REQUEST", message: "当前状态不可变更" });

      const rule = allowed.find((r) => r.to === input.newStatus);
      if (!rule) throw new TRPCError({ code: "BAD_REQUEST", message: `不能变更为"${input.newStatus}"` });

      if (rule.by === "leader" && ctx.user.role !== "leader") {
        throw new TRPCError({ code: "FORBIDDEN", message: "此操作需要负责人执行" });
      }
      if (rule.by === "teacher" && topic.creatorId !== ctx.user.id && ctx.user.role !== "leader" && ctx.user.role !== "editor") {
        throw new TRPCError({ code: "FORBIDDEN", message: "只能操作自己的选题" });
      }

      await db.update(topics).set({ status: input.newStatus, updatedAt: new Date() }).where(eq(topics.id, input.id));
      return { success: true };
    }),

  // Feature 1: Soft delete instead of hard delete
  publish: protectedProcedure
    .input(
      z.object({
        topicId: z.number(),
        xhsNoteUrl: z.string().min(1, "请填写笔记链接").refine(isValidXhsNoteUrl, XHS_URL_HINT),
        coverImage: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      rejectRetiredPublishingWorkflow("选题不再参与发布，请到帖子管理直接上传小红书链接");
      const [topic] = await db.select().from(topics).where(eq(topics.id, input.topicId)).limit(1);
      if (!topic) throw new TRPCError({ code: "NOT_FOUND", message: "选题不存在" });
      if (topic.status === "published") {
        return { success: true };
      }
      if (topic.status !== "writing") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "只有写作中的选题才能发布" });
      }
      if (topic.creatorId !== ctx.user.id && ctx.user.role !== "leader") {
        throw new TRPCError({ code: "FORBIDDEN", message: "只能发布自己的选题" });
      }

      // 从「粘贴的链接/分享口令」中提取可点击的绝对链接，避免整段文案被当成相对路径而跳首页
      const cleanUrl = extractNoteUrl(input.xhsNoteUrl);
      if (!cleanUrl) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "未能识别有效的笔记链接，请粘贴包含 http(s) 的小红书链接" });
      }

      // 笔记发布时间取「计划发布时间」，而不是系统录入此刻（否则数据里显示成创建时间）
      const publishDate = topic.plannedPublishDate ? new Date(topic.plannedPublishDate) : new Date();

      const existing = await db.select({ id: notes.id }).from(notes).where(eq(notes.topicId, topic.id)).limit(1);
      if (existing.length > 0) {
        // Note already exists — update with publish info (cover image, URL)
        await db.update(notes).set({
          xhsNoteUrl: cleanUrl,
          coverImage: input.coverImage || null,
          publishedAt: publishDate,
        }).where(eq(notes.topicId, topic.id));
      } else {
        await db.insert(notes).values({
          topicId: topic.id,
          accountId: topic.accountId,
          finalTitle: topic.title,
          xhsNoteUrl: cleanUrl,
          coverImage: input.coverImage || null,
          publishedAt: publishDate,
        });
      }

      await db
        .update(topics)
        .set({ status: "published", updatedAt: new Date() })
        .where(eq(topics.id, input.topicId));

      return { success: true };
    }),

  // Republish: overwrite existing note with new info
  republish: protectedProcedure
    .input(
      z.object({
        topicId: z.number(),
        title: z.string().min(1).optional(),
        xhsNoteUrl: z.string().min(1, "请填写笔记链接"),
        coverImage: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      rejectRetiredPublishingWorkflow("选题不再参与发布，请到帖子管理直接上传小红书链接");
      const [topic] = await db.select().from(topics).where(eq(topics.id, input.topicId)).limit(1);
      if (!topic) throw new TRPCError({ code: "NOT_FOUND", message: "选题不存在" });
      if (topic.status !== "published") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "只有已发布的选题才能重新上传" });
      }
      if (topic.creatorId !== ctx.user.id && ctx.user.role !== "leader") {
        throw new TRPCError({ code: "FORBIDDEN", message: "没有权限操作" });
      }

      // 同 publish：清洗成可点击的绝对链接
      const cleanUrl = extractNoteUrl(input.xhsNoteUrl);
      if (!cleanUrl) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "未能识别有效的笔记链接，请粘贴包含 http(s) 的小红书链接" });
      }

      // Update topic title if provided
      const effectiveTitle = input.title?.trim() || topic.title;
      if (input.title && input.title.trim() !== topic.title) {
        await db.update(topics).set({ title: input.title.trim(), updatedAt: new Date() }).where(eq(topics.id, input.topicId));
      }

      // 重新上传同样用计划发布时间，保证发布时间不被改成「现在」
      const publishDate = topic.plannedPublishDate ? new Date(topic.plannedPublishDate) : new Date();

      const existing = await db.select({ id: notes.id }).from(notes).where(eq(notes.topicId, topic.id)).limit(1);
      if (existing.length > 0) {
        // Overwrite existing note; only update coverImage if a new one was provided
        const updateData: Record<string, any> = {
          finalTitle: effectiveTitle,
          xhsNoteUrl: cleanUrl,
          publishedAt: publishDate,
        };
        if (input.coverImage !== undefined) {
          updateData.coverImage = input.coverImage || null;
        }
        await db.update(notes).set(updateData).where(eq(notes.topicId, topic.id));
      } else {
        // Create if somehow missing
        await db.insert(notes).values({
          topicId: topic.id,
          accountId: topic.accountId,
          finalTitle: effectiveTitle,
          xhsNoteUrl: cleanUrl,
          coverImage: input.coverImage || null,
          publishedAt: publishDate,
        });
      }

      await db.update(topics).set({ updatedAt: new Date() }).where(eq(topics.id, input.topicId));
      return { success: true };
    }),

  // Feature 1: Soft delete
  delete: protectedProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const [topic] = await db.select().from(topics).where(eq(topics.id, input.id)).limit(1);
      if (!topic) throw new TRPCError({ code: "NOT_FOUND", message: "选题不存在" });

      if (ctx.user.role !== "leader" && topic.creatorId !== ctx.user.id) {
        throw new TRPCError({ code: "FORBIDDEN", message: "没有权限删除" });
      }

      // Soft delete: set deletedAt timestamp
      await tracked(ctx.user.id, "选题移入回收箱", tx => tx
        .update(topics)
        .set({ deletedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(topics.id, input.id), isNull(topics.deletedAt))).returning(), row => operation(row, row.title));

      return { success: true };
    }),

  listTypes: protectedProcedure.query(async () => {
    const result = await db
      .selectDistinct({ topicType: topics.topicType })
      .from(topics)
      .where(isNull(topics.deletedAt))
      .orderBy(topics.topicType);
    return Array.from(new Set([...PRESET_TOPIC_TYPES, ...result.map((r) => r.topicType)]))
      .sort((a, b) => a.localeCompare(b, "zh-CN"));
  }),

  listTypesWithCount: leaderProcedure.query(async () => {
    const dbResult = await db
      .select({
        topicType: topics.topicType,
        count: sql<number>`count(*)::int`,
      })
      .from(topics)
      .where(isNull(topics.deletedAt))
      .groupBy(topics.topicType)
      .orderBy(topics.topicType);

    const dbMap = new Map(dbResult.map((r) => [r.topicType, r.count]));

    for (const preset of PRESET_TOPIC_TYPES) {
      if (!dbMap.has(preset)) {
        dbMap.set(preset, 0);
      }
    }

    return Array.from(dbMap.entries())
      .map(([topicType, count]) => ({ topicType, count }))
      .sort((a, b) => a.topicType.localeCompare(b.topicType, "zh-CN"));
  }),

  renameType: leaderProcedure
    .input(z.object({ oldType: z.string().min(1), newType: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const affected = await tracked(ctx.user.id, "更名选题类型", tx => tx
        .update(topics)
        .set({ topicType: input.newType, updatedAt: new Date() })
        .where(and(eq(topics.topicType, input.oldType), changed(topics, {topicType:input.newType})))
        .returning({ id: topics.id, accountId:topics.accountId, title:topics.title }), row => operation(row, row.title));
      return { success: true, updatedCount: affected.length };
    }),

  deleteType: leaderProcedure
    .input(z.object({ topicType: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const affected = await tracked(ctx.user.id, "移除选题类型", tx => tx
        .update(topics)
        .set({ topicType: "未分类", updatedAt: new Date() })
        .where(and(eq(topics.topicType, input.topicType), changed(topics, {topicType:"未分类"})))
        .returning({ id: topics.id, accountId:topics.accountId, title:topics.title }), row => operation(row, row.title));
      return { success: true, updatedCount: affected.length };
    }),
});
