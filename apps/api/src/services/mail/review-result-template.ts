import {
  BRAND_NAME,
  BRAND_SUBTITLE,
  COLOR,
  FONT_MONO,
  FONT_SANS,
  escapeHtml,
  type RenderedEmail,
} from './verification-template';

export interface ReviewResultEmailInput {
  to: string;
  /** 投稿标题（已截断） */
  title: string;
  approved: boolean;
  /** 驳回原因（通过时忽略） */
  reviewNote?: string | null;
  /** 站内跳转链接（配置了站点域名时为绝对地址，否则为相对路径） */
  linkUrl: string;
}

/**
 * 投稿审核结果邮件：与验证码邮件同一套品牌设计 token（白底黑粗边方角卡片）。
 * 仅在站长开启「审核结果邮件」且邮件服务已配置时发送。
 */
export function renderReviewResultEmail({
  to,
  title,
  approved,
  reviewNote,
  linkUrl,
}: ReviewResultEmailInput): RenderedEmail {
  const safeTitle = escapeHtml(title);
  const safeEmail = escapeHtml(to);
  const safeLink = escapeHtml(linkUrl);
  const safeNote = escapeHtml(reviewNote ?? '');
  const resultLabel = approved ? '已通过' : '未通过';
  const year = new Date().getFullYear();
  const subject = `【${BRAND_NAME}】投稿审核结果：${resultLabel}`;

  const text = [
    `${BRAND_NAME} · 投稿审核结果`,
    '',
    `你的投稿《${title}》${approved ? '已通过审核' : '未通过审核'}。`,
    ...(approved ? [] : ['', `驳回原因：${reviewNote ?? ''}`]),
    '',
    `查看详情：${linkUrl}`,
    '',
    `本邮件发送给 ${to}，由系统自动发送，请勿直接回复。`,
    `© ${year} ${BRAND_NAME}`,
  ].join('\n');

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="color-scheme" content="light" />
<meta name="supported-color-schemes" content="light" />
<title>${escapeHtml(subject)}</title>
<style type="text/css">
  body, table, td, a { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
  table, td { mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
  body { margin: 0 !important; padding: 0 !important; width: 100% !important; }
  @media only screen and (max-width: 480px) {
    .container { width: 100% !important; }
    .px { padding-left: 20px !important; padding-right: 20px !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;background-color:${COLOR.page};">
  <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background-color:${COLOR.page};">
    <tr>
      <td align="center" style="padding:32px 16px;">
        <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="600" class="container" style="width:600px;max-width:600px;background-color:#ffffff;border:2px solid ${COLOR.cardBorder};">
          <tr>
            <td class="px" style="padding:28px 40px 0 40px;">
              <span style="display:block;font-family:${FONT_SANS};font-size:16px;font-weight:900;color:${COLOR.ink};">${BRAND_NAME}</span>
              <span style="display:block;margin-top:3px;font-family:${FONT_MONO};font-size:10px;font-weight:bold;color:${COLOR.accent};letter-spacing:2.5px;">${BRAND_SUBTITLE}</span>
            </td>
          </tr>
          <tr>
            <td class="px" style="padding:28px 40px 0 40px;font-family:${FONT_SANS};">
              <h1 style="margin:0;font-size:24px;line-height:34px;font-weight:900;color:${COLOR.ink};">投稿审核结果：${resultLabel}</h1>
              <p style="margin:12px 0 0 0;font-size:14px;line-height:24px;color:${COLOR.body};">
                你的投稿《${safeTitle}》${approved ? '已通过审核，感谢分享！' : '未通过审核。'}
              </p>
              ${approved ? '' : `<p style="margin:8px 0 0 0;font-size:13px;line-height:22px;color:${COLOR.accentText};background-color:${COLOR.accentSoftBg};border-left:4px solid ${COLOR.accent};padding:12px 14px;">驳回原因：${safeNote}</p>`}
              <p style="margin:8px 0 0 0;font-size:12px;line-height:20px;color:${COLOR.muted};">账号邮箱：${safeEmail}</p>
            </td>
          </tr>
          <tr>
            <td class="px" style="padding:24px 40px 0 40px;font-family:${FONT_SANS};">
              <a href="${safeLink}" style="display:inline-block;padding:12px 24px;background-color:${COLOR.ink};color:#ffffff;font-size:14px;font-weight:900;text-decoration:none;">查看详情</a>
              <p style="margin:10px 0 0 0;font-size:12px;line-height:20px;color:${COLOR.muted};">按钮无法点击时请复制打开：${safeLink}</p>
            </td>
          </tr>
          <tr>
            <td class="px" style="padding:24px 40px 0 40px;">
              <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="width:100%;border-top:1px solid ${COLOR.footerBorder};">
                <tr>
                  <td style="padding:16px 0 28px 0;font-family:${FONT_MONO};font-size:11px;line-height:18px;color:${COLOR.muted};">
                    本邮件由系统自动发送，请勿直接回复。<br />${BRAND_SUBTITLE}<br />© ${year} ${BRAND_NAME} · ChiliChill 粉丝导航站
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, html, text };
}
