import { describe, expect, it } from 'vitest';

import { sanitizeText } from '@/utils/output-sanitizer';

const BLOCKED = '[BLOCKED: Cookie/query string data]';

describe('sanitizeText: code and prose pass through', () => {
  const samples: Record<string, string> = {
    'spaced assignments': 'let a = 1; let b = 2; const c = a + b;',
    prose: 'Set width = 10; then height = 20 and press Save.',
    'minified js': 'function e(t){var n=t.a;return n&&t.b?n(t.c):null}var r=e(1);r=r+1;',
    'js with logical and': 'if(a=b.c&&d=e.f){x(a)}',
    'js bundle piece': 'const msg=t("form.error");const ok=!!msg;if(ok){show(msg,{type:"error"})}',
    css: '.a{color:red;margin:0}.b{padding:1px 2px;background:url(x.png)}',
    html: '<div class="a b" id="x"><input type="text" name="phone"></div>',
    'minified statements': 'const a=1;let b=e.phone;if(!b){t.phoneEmpty=r("x")}',
    'minified member assignments': 'e.a=t;n.b=function(){return 1};var c=d&&f',
    'url without secrets': 'https://example.com/path?page=2&sort=name&lang=en',
  };

  for (const [name, text] of Object.entries(samples)) {
    it(`keeps ${name}`, () => {
      expect(sanitizeText(text)).toEqual({ text, redacted: false });
    });
  }
});

describe('sanitizeText: secrets stay hidden', () => {
  it('blocks a cookie string', () => {
    expect(sanitizeText('a=1; b=2').text).toBe(BLOCKED);
    expect(sanitizeText('_ga=GA1.2.123; theme=dark; lang=en').text).toBe(BLOCKED);
  });

  it('blocks a single string with many cookies and flags', () => {
    const many = Array.from({ length: 30 }, (_, i) => `c${i}=v${i}x`).join('; ');
    expect(sanitizeText(many).text).toBe(BLOCKED);
    expect(sanitizeText('id=abc123; Path=/; Secure; HttpOnly').text).toBe(BLOCKED);
    expect(sanitizeText('id=abc123; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Path=/').text).toBe(
      BLOCKED,
    );
  });

  it('blocks cookie strings whatever one value contains', () => {
    const cases = [
      'g_state={"i_l":0}; SAPISID=FAKEbbbb2222; NID=511=FAKEcccc3333; lang=en',
      'name=John Smith; connect.sid=s%3AFAKEdddd4444; PHPSESSID=FAKEeeee5555',
      'consent={"a":true,"b":[1,2]}; JSESSIONID=FAKEffff6666',
      'q="a (b) [c]"; x=1',
      'f=fn(a,b); SID=FAKEgggg7777',
      "a=<b>; 'q'=1; PHPSESSID=FAKEhhhh8888",
    ];
    for (const c of cases) expect(sanitizeText(c).text, c).toBe(BLOCKED);
  });
});

describe('sanitizeText: odd cookie shapes and labels', () => {
  it('blocks cookie strings with a nameless cookie, odd names or extra spaces', () => {
    const cases = [
      'xyz; foo=FAKEjjjj0001; bar=FAKEkkkk0002',
      'a1b2; c3; foo=FAKEjjjj0001; bar=FAKEkkkk0002',
      'foo:v2=FAKEjjjj0001; bar@x=FAKEkkkk0002',
      'foo=FAKEjjjj0001;  bar=FAKEkkkk0002',
    ];
    for (const c of cases) expect(sanitizeText(c).text, c).toBe(BLOCKED);
  });

  it('blocks a JSON-quoted cookie string and a Set-Cookie value with one pair', () => {
    const cases = [
      '"acct=FAKEjjjj0001; kdt=FAKEkkkk0002; ct0=FAKEllll0003"',
      'x(1)=on; acct=FAKEjjjj0001; kdt=FAKEkkkk0002',
      'acct=FAKEjjjj0001; Secure; HttpOnly',
    ];
    for (const c of cases) expect(sanitizeText(c).text, c).toBe(BLOCKED);
  });

  it('hides a labelled Cookie header whatever its values hold', () => {
    const cases = [
      'Cookie: g_state={"i_l":0}; acct=FAKEjjjj0001; kdt=FAKEkkkk0002',
      'Set-Cookie: acct="FAKEjjjj0001"; Path=/; HttpOnly',
      'Cookie: name=John Smith; acct=FAKEjjjj0001',
      'Cookie: a=FAKEjjjj0001, b=FAKEkkkk0002',
      '{"cookie":"acct=FAKEjjjj0001; kdt=FAKEkkkk0002"}',
    ];
    for (const c of cases) expect(sanitizeText(c).text, c).not.toMatch(/FAKE/);
    const keep = 'var a={cookie: navigator.cookieEnabled?1:0,w:window.innerWidth};render(a)';
    expect(sanitizeText(keep).text).toContain('render(a)');
    const r = sanitizeText('ok\nCookie: a=1; b=2 c\nnext line');
    expect(r.text).toContain('next line');
  });

  it('redacts compound secret names in URLs', () => {
    const r = sanitizeText('https://example.com/cb?client_id=abc&client_secret=FAKEjjjj0001');
    expect(r.text).not.toContain('FAKE');
  });

  it('stays fast on long strings that start many name matches', () => {
    const start = Date.now();
    sanitizeText('__Secure-' + 'sid'.repeat(30000));
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it('blocks empty-name cookies and query strings with a bare flag', () => {
    const cases = [
      '=FAKEjjjj0001; theme=dark; foo=FAKEkkkk0002',
      'foo=FAKEjjjj0001; =FAKEkkkk0002',
      'foo=FAKEjjjj0001&debug&bar=FAKEkkkk0002',
      '?a=1&debug&b=FAKEjjjj0001',
    ];
    for (const c of cases) expect(sanitizeText(c).text, c).toBe(BLOCKED);
  });

  it('keeps code with ampersands and assignments', () => {
    for (const c of ['a&&b', 'x=1&&y', 'a===b&&c!==d', 'x=1&y']) {
      expect(sanitizeText(c), c).toEqual({ text: c, redacted: false });
    }
  });

  it('keeps code that starts with a statement keyword', () => {
    for (const c of ['return; a=1; b=2', 'break; x=1; y=2', 'x++; a=1; b=2']) {
      expect(sanitizeText(c), c).toEqual({ text: c, redacted: false });
    }
  });

  it('redacts session cookies inside longer text even with odd neighbours', () => {
    const t =
      'dump: g_state={"i_l":0} PHPSESSID=FAKEaaaa1111 and connect.sid=s%3AFAKEbbbb2222 ' +
      'then ASP.NET_SessionId=FAKEcccc3333 __Secure-1PSID=FAKEdddd4444 SAPISID=FAKEeeee5555 ' +
      'mysessid=FAKEffff6666 login_token=FAKEgggg7777 end';
    const r = sanitizeText(t);
    expect(r.text).not.toMatch(/FAKE/);
    expect(r.text).toContain('dump:');
    expect(r.text).toContain('end');
  });
});

describe('sanitizeText: query strings and labelled headers', () => {
  it('does not expose secret query parameters', () => {
    const q = [
      '?a=1&token=FAKEiiii9999',
      'a={"x":[1]}&token=FAKEiiii9999',
      'a="q"&sid=FAKEiiii9999',
    ];
    for (const c of q) expect(sanitizeText(c).text, c).not.toContain('FAKE');
    expect(sanitizeText('see ?a=1&token="FAKE x y"&b=2 ok').text).not.toContain('FAKE');
  });

  it('blocks a query string', () => {
    expect(sanitizeText('a=1&b=2').text).toBe(BLOCKED);
    expect(sanitizeText('?user=bob&key=zzz').text).toBe(BLOCKED);
  });

  it('redacts secret parameters in URLs', () => {
    const r = sanitizeText('https://example.com/cb?page=2&token=abc123&sid=xyz');
    expect(r.redacted).toBe(true);
    expect(r.text).not.toContain('abc123');
    expect(r.text).not.toContain('xyz');
    expect(r.text).toContain('page=2');
  });

  it('redacts a whole cookie header inside longer text, not only the first pair', () => {
    const r = sanitizeText('Request failed.\nCookie: a=111; b=222; c=333\nDone, see the log.');
    expect(r.redacted).toBe(true);
    for (const v of ['111', '222', '333']) expect(r.text).not.toContain(v);
    expect(r.text).toContain('Done, see the log.');
  });

  it('redacts Set-Cookie and cookie assignments inside text', () => {
    const r = sanitizeText('log: Set-Cookie: sessionid=s3cr3t; Path=/; HttpOnly -- end');
    expect(r.text).not.toContain('s3cr3t');
    expect(sanitizeText('x document.cookie = foo=bar; y').text).not.toContain('foo=bar');
  });

  it('redacts a sensitive pair after a semicolon', () => {
    const r = sanitizeText('note: lang=en; sessionid=s3cr3t; more');
    expect(r.text).not.toContain('s3cr3t');
  });
});

describe('sanitizeText: other secret formats', () => {
  it('redacts bearer tokens and JWTs', () => {
    expect(sanitizeText('Authorization: Bearer abc.def-123').text).not.toContain('abc.def-123');
    const jwt = 'aaaaaaaaaaaa.bbbbbbbbbbbb.cccccccccccc';
    expect(sanitizeText(`t ${jwt} t`).text).toBe('t <redacted_jwt> t');
  });

  it('still blocks whole-string Base64 and hex', () => {
    expect(sanitizeText('QUJDREVGR0hJSktMTU5PUFFSU1RV').text).toBe(
      '[BLOCKED: Base64 encoded data]',
    );
    expect(sanitizeText('0123456789abcdef0123456789abcdef').redacted).toBe(true);
  });
});
