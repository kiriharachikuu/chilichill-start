import type { FastifyBaseLogger } from 'fastify';
import { NOTIFICATION_TYPE_LABELS, type AnyNotificationType, type NotificationType } from '@spaceport/shared';
import { prisma } from '../prisma';
import { getStoredNotificationSettings } from './notification-settings';
import { isMailConfigured } from './mail/settings';
import { deliverMailInBackground } from './mail/mailer';
import { renderReviewResultEmail } from './mail/review-result-template';
import { getStoredQQBotSettings } from './qq-bot/settings';

// ===== 站内互动通知服务（P0 方向二）=====
// 统一规则：
// 1. 所有 background 包装 fire-and-forget：void async + try/catch + log.error，失败不重试、不影响主流程；
// 2. 触发者 === 接收者时跳过（自赞 / 自评 / 自审不产生通知）；
// 3. LIKE_RECEIVED 去重：同收件人同作品（按 linkUrl 定位）已有未读点赞通知时，
//    只更新其 content / createdAt，不新增记录；已读后再收到点赞则新建。

export interface CreateNotificationInput {
  /** 接收者 userId */
  userId: string;
  type: AnyNotificationType;
  content: string;
  /** 站内相对跳转路径；无落地页时为 null */
  linkUrl: string | null;
  /** 触发者 userId；与接收者相同时跳过 */
  actorId?: string | null;
  /** LIKE_RECEIVED 命中去重时改用的聚合文案（如「xx 等赞了你的作品」） */
  aggregateContent?: string;
}

/** 文案中的标题 / 摘要统一截断 30 字 */
function truncate(text: string, max = 30): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * 创建一条站内通知（title 取类型文案）。
 * 供各 background 包装调用；直接调用时异常会抛给调用方。
 */
export async function createNotification(input: CreateNotificationInput): Promise<void> {
  if (input.actorId && input.actorId === input.userId) {
    return;
  }
  if (input.type === 'LIKE_RECEIVED') {
    const existing = await prisma.notification.findFirst({
      where: {
        userId: input.userId,
        type: 'LIKE_RECEIVED',
        readAt: null,
        linkUrl: input.linkUrl,
      },
    });
    if (existing) {
      await prisma.notification.update({
        where: { id: existing.id },
        data: { content: input.aggregateContent ?? input.content, createdAt: new Date() },
      });
      return;
    }
  }
  await prisma.notification.create({
    data: {
      userId: input.userId,
      type: input.type,
      title: NOTIFICATION_TYPE_LABELS[input.type],
      content: input.content,
      linkUrl: input.linkUrl,
    },
  });
}

/** 触发者昵称（用户已注销等场景兜底「有人」） */
async function actorNickname(actorId: string): Promise<string> {
  const actor = await prisma.user.findUnique({ where: { id: actorId }, select: { nickname: true } });
  return actor?.nickname ?? '有人';
}

export interface SubmissionReviewedNotifyInput {
  submitterId: string;
  reviewerId: string;
  approved: boolean;
  entityType: string;
  /** 投稿标题（服务内截断） */
  title: string;
  /** 审核通过后的实体 id（画廊作品用于 focus 跳转） */
  targetId?: string | null;
  reviewNote?: string | null;
}

/**
 * 审核结果通知（通过 / 驳回，单条与批量共用）。
 * linkUrl：画廊通过 → /gallery?focus=<id>；其余（含全部驳回）→ /me?tab=submissions。
 * 站长开启审核结果邮件且邮件服务已配置时，追发结果邮件（失败仅记日志）。
 */
export function notifySubmissionReviewedInBackground(
  input: SubmissionReviewedNotifyInput,
  log: FastifyBaseLogger,
): void {
  void (async () => {
    try {
      const title = truncate(input.title);
      const linkUrl =
        input.approved && input.entityType === 'GALLERY' && input.targetId
          ? `/gallery?focus=${input.targetId}`
          : '/me?tab=submissions';
      const content = input.approved
        ? `你的投稿《${title}》已通过审核${input.entityType === 'GALLERY' ? '，快去画廊看看吧' : ''}`
        : `你的投稿《${title}》未通过审核：${input.reviewNote ?? ''}`;
      await createNotification({
        userId: input.submitterId,
        actorId: input.reviewerId,
        type: input.approved ? 'SUBMISSION_APPROVED' : 'SUBMISSION_REJECTED',
        content,
        linkUrl,
      });

      // 审核结果邮件：默认关闭；开启且邮件已配置、投稿人有邮箱时才发送
      const settings = await getStoredNotificationSettings();
      if (!settings.reviewResultMailEnabled || !(await isMailConfigured())) {
        return;
      }
      const submitter = await prisma.user.findUnique({
        where: { id: input.submitterId },
        select: { email: true },
      });
      if (!submitter?.email) {
        return;
      }
      const { siteBaseUrl } = await getStoredQQBotSettings();
      const absoluteLink = siteBaseUrl
        ? `${siteBaseUrl.replace(/\/+$/, '')}${linkUrl}`
        : linkUrl;
      const message = renderReviewResultEmail({
        to: submitter.email,
        title,
        approved: input.approved,
        reviewNote: input.reviewNote,
        linkUrl: absoluteLink,
      });
      deliverMailInBackground({ to: submitter.email, ...message }, log, 'review-result');
    } catch (error) {
      log.error({ err: error, submitterId: input.submitterId }, '审核结果通知发送失败');
    }
  })();
}

export interface CommentNotifyInput {
  imageId: string;
  imageTitle: string | null;
  /** 作品作者（匿名作品为 null，不发 RECEIVED） */
  uploaderId: string | null;
  actorId: string;
  /** 被回复的顶层评论作者；顶层评论为 null */
  parentAuthorId?: string | null;
  commentContent: string;
}

/**
 * 评论通知：顶层评论 → 作品作者 COMMENT_RECEIVED；
 * 回复 → 父评论作者 COMMENT_REPLY + 作品作者 COMMENT_RECEIVED。
 * 同一人同时命中两类时按 REPLY > RECEIVED 只发一条；触发者自己的通知跳过。
 */
export function notifyCommentInBackground(input: CommentNotifyInput, log: FastifyBaseLogger): void {
  void (async () => {
    try {
      const recipients = new Map<string, NotificationType>();
      if (input.uploaderId && input.uploaderId !== input.actorId) {
        recipients.set(input.uploaderId, 'COMMENT_RECEIVED');
      }
      if (input.parentAuthorId && input.parentAuthorId !== input.actorId) {
        // REPLY 优先：同一人既是作者又被回复时覆盖为 REPLY
        recipients.set(input.parentAuthorId, 'COMMENT_REPLY');
      }
      if (recipients.size === 0) {
        return;
      }
      const nickname = await actorNickname(input.actorId);
      const title = truncate(input.imageTitle ?? '未命名作品');
      const excerpt = truncate(input.commentContent);
      for (const [userId, type] of recipients) {
        await createNotification({
          userId,
          actorId: input.actorId,
          type,
          content:
            type === 'COMMENT_REPLY'
              ? `${nickname} 回复了你在《${title}》下的评论：${excerpt}`
              : `${nickname} 评论了你的作品《${title}》：${excerpt}`,
          linkUrl: `/gallery?focus=${input.imageId}`,
        });
      }
    } catch (error) {
      log.error({ err: error, imageId: input.imageId }, '评论通知发送失败');
    }
  })();
}

export interface LikeReceivedNotifyInput {
  imageId: string;
  imageTitle: string | null;
  uploaderId: string | null;
  actorId: string;
}

/** 点赞通知：仅新增点赞时调用（取消点赞不发）；未读去重在 createNotification 内完成 */
export function notifyLikeReceivedInBackground(
  input: LikeReceivedNotifyInput,
  log: FastifyBaseLogger,
): void {
  void (async () => {
    try {
      if (!input.uploaderId || input.uploaderId === input.actorId) {
        return;
      }
      const nickname = await actorNickname(input.actorId);
      const title = truncate(input.imageTitle ?? '未命名作品');
      await createNotification({
        userId: input.uploaderId,
        actorId: input.actorId,
        type: 'LIKE_RECEIVED',
        content: `${nickname} 赞了你的作品《${title}》`,
        aggregateContent: `${nickname} 等赞了你的作品《${title}》`,
        linkUrl: `/gallery?focus=${input.imageId}`,
      });
    } catch (error) {
      log.error({ err: error, imageId: input.imageId }, '点赞通知发送失败');
    }
  })();
}

/** 新增关注通知：仅新关注时调用（取关不发）；自关注由调用方拦截，这里再兜底跳过 */
export function notifyFollowReceivedInBackground(
  followerId: string,
  followeeId: string,
  log: FastifyBaseLogger,
): void {
  void (async () => {
    try {
      if (followerId === followeeId) {
        return;
      }
      const follower = await prisma.user.findUnique({
        where: { id: followerId },
        select: { uid: true, nickname: true },
      });
      await createNotification({
        userId: followeeId,
        actorId: followerId,
        type: 'FOLLOW_RECEIVED',
        content: `${follower?.nickname ?? '有人'} 关注了你`,
        linkUrl: follower?.uid != null ? `/space/${follower.uid}` : null,
      });
    } catch (error) {
      log.error({ err: error, followerId, followeeId }, '关注通知发送失败');
    }
  })();
}

/**
 * 关注动态通知：画廊投稿审核通过后给作者的全部粉丝发 FOLLOWED_NEW_WORK。
 * 管理员直发不触发（仅投稿审核路径调用）。
 */
export function notifyFollowersNewWorkInBackground(
  uploaderId: string,
  imageId: string,
  title: string | null | undefined,
  log: FastifyBaseLogger,
): void {
  void (async () => {
    try {
      const followers = await prisma.follow.findMany({
        where: { followeeId: uploaderId },
        select: { followerId: true },
      });
      if (followers.length === 0) {
        return;
      }
      const nickname = await actorNickname(uploaderId);
      const workTitle = truncate(title || '新作品');
      await prisma.notification.createMany({
        data: followers.map((follower) => ({
          userId: follower.followerId,
          type: 'FOLLOWED_NEW_WORK',
          title: NOTIFICATION_TYPE_LABELS.FOLLOWED_NEW_WORK,
          content: `${nickname} 发布了新作品《${workTitle}》`,
          linkUrl: `/gallery?focus=${imageId}`,
        })),
      });
    } catch (error) {
      log.error({ err: error, uploaderId, imageId }, '关注动态通知发送失败');
    }
  })();
}

/** 勋章发放成功通知（注册自动发放不调用；重复发放不发） */
export function notifyBadgeGrantedInBackground(
  userId: string,
  badgeName: string,
  log: FastifyBaseLogger,
): void {
  void (async () => {
    try {
      const user = await prisma.user.findUnique({ where: { id: userId }, select: { uid: true } });
      await createNotification({
        userId,
        type: 'BADGE_GRANTED',
        content: `恭喜获得勋章「${badgeName}」`,
        linkUrl: user?.uid != null ? `/space/${user.uid}?tab=badges` : null,
      });
    } catch (error) {
      log.error({ err: error, userId }, '勋章通知发送失败');
    }
  })();
}
