/**
 * Email helpers used by the "awaiting approval" notification (review L-3, N-1, N-2).
 */
const { escapeHtml, headerSafe, htmlToText } = require('../emailService');

describe('email helpers', () => {
  test('headerSafe removes CR/LF and bounds the length', () => {
    expect(headerSafe('Ada\r\nBcc: someone@example.com')).toBe('Ada Bcc: someone@example.com');
    expect(headerSafe('x'.repeat(500), 80)).toHaveLength(80);
    expect(headerSafe(undefined)).toBe('');
  });

  test('escapeHtml keeps zero and escapes markup', () => {
    expect(escapeHtml(0)).toBe('0');
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml('<b>"O\'Neil" & co</b>')).toBe('&lt;b&gt;&quot;O&#039;Neil&quot; &amp; co&lt;/b&gt;');
  });

  test('htmlToText decodes the entities escapeHtml produced, once', () => {
    expect(htmlToText(`<p>${escapeHtml("O'Neil & <Co>")}</p>`)).toBe("O'Neil & <Co>");
    expect(htmlToText('<p>&amp;lt;</p>')).toBe('&lt;');
  });
});
