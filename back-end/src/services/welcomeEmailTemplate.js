const { readFileSync } = require('node:fs');
const path = require('node:path');

const SUBJECT = 'Chào mừng bạn đến với Job Connect!';
const CTA = 'Hoàn thiện hồ sơ';
const HOTLINE = '0797 510 937';
const COPY = new Map([
  ['CANDIDATE', {
    destination: '/profile',
    wish: 'Chúc bạn tìm được công việc phù hợp và có thêm nhiều cơ hội phát triển nghề nghiệp.',
    guidance: 'Mở mục Hồ sơ cá nhân để cập nhật kinh nghiệm, kỹ năng và vị trí mong muốn.'
  }],
  ['RECRUITER', {
    destination: '/recruiter?section=company',
    wish: 'Chúc bạn tìm được người phù hợp và xây dựng đội ngũ như mong muốn.',
    guidance: 'Mở Hồ sơ doanh nghiệp để bổ sung thông tin công ty và xem hướng dẫn xác minh trước khi gửi tin tuyển dụng.'
  }]
]);

let fontStyles;
function lexendStyles() {
  fontStyles ??= readFileSync(path.join(__dirname, 'assets', 'welcome-lexend.css'), 'utf8');
  return fontStyles;
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

function renderWelcomeEmail({ role, fullName }, frontendUrl) {
  const copy = COPY.get(role);
  if (!copy || typeof fullName !== 'string' || !fullName.trim()) throw new Error('Invalid welcome template input');
  const origin = new URL(frontendUrl);
  if (!['https:', 'http:'].includes(origin.protocol) || origin.username || origin.password ||
      origin.pathname !== '/' || origin.search || origin.hash) throw new Error('Invalid welcome application origin');

  const name = fullName.replace(/[\x00-\x1F\x7F]/g, ' ').trim();
  const url = new URL(copy.destination, origin.origin).href;
  const intro = 'Cảm ơn bạn đã tham gia Job Connect. ' + copy.wish;
  const text = [
    SUBJECT, 'Chào ' + name + ',', intro, CTA + '\n' + url + '\n' + copy.guidance,
    'Thân mến,\nĐội ngũ Job Connect', 'Hotline hỗ trợ ' + HOTLINE
  ].join('\n\n');

  // Inline presentation styles keep the approved card legible in clients that strip CSS.
  const html = `<!doctype html>
<html lang="vi">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${SUBJECT}</title><style>${lexendStyles()}</style></head>
<body style="margin:0;background:#eff6ff;color:#17243b;font:400 16px/1.6 Lexend,Arial,sans-serif">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="height:100vh;background:#eff6ff">
    <tr><td align="center" valign="middle" style="padding:16px">
      <table role="presentation" width="650" cellpadding="0" cellspacing="0" style="width:100%;max-width:650px;background:#fff;border:1px solid #d6e0ec;border-radius:18px;overflow:hidden;box-shadow:0 14px 36px rgba(23,50,86,.11);font:inherit;color:inherit">
        <tr><td style="padding:22px 32px;border-top:4px solid #1d5fd1;border-bottom:1px solid #d6e0ec">
          <table role="presentation" cellpadding="0" cellspacing="0" style="font:inherit;color:inherit"><tr>
            <td width="38" height="38" align="center" valign="middle" style="width:38px;height:38px;border-radius:11px;background:#1d5fd1;color:#fff;font-size:13px;font-weight:700">JC</td>
            <td style="padding-left:11px;font-weight:700;letter-spacing:-.02em">Job Connect</td>
          </tr></table>
        </td></tr>
        <tr><td style="padding:34px 32px">
          <h1 style="margin:0 0 16px;font-size:28px;line-height:1.25;font-weight:700">${SUBJECT}</h1>
          <p style="margin:0 0 16px">Chào ${escapeHtml(name)},</p>
          <p style="margin:0 0 16px">${intro}</p>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eff6ff;border-radius:12px;font:inherit;color:inherit">
            <tr><td style="padding:14px 16px">
              <a href="${escapeHtml(url)}" style="display:block;margin-bottom:3px;color:#17243b;font-weight:700;text-decoration:none">${CTA}</a>
              <p style="margin:0">${copy.guidance}</p>
            </td></tr>
          </table>
          <p style="margin:16px 0 0">Thân mến,<br><strong>Đội ngũ Job Connect</strong></p>
        </td></tr>
        <tr><td style="padding:16px 32px;background:#edf3fa;color:#52637b;font-size:14px">Hotline hỗ trợ <strong>${HOTLINE}</strong></td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

  return { subject: SUBJECT, text, html };
}

module.exports = { renderWelcomeEmail };
