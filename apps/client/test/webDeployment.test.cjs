const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const { MONKY_MINIAPPS_URL, createServerInviteLink, miniappsFrameSource, parseServerInviteLink } = require('@monky/shared');

const root = path.resolve(__dirname, '..', '..', '..');

const config = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));

function siteCsp() {
  const header = config.headers.flatMap((rule) => rule.headers).find((entry) => entry.key === 'Content-Security-Policy');
  return Object.fromEntries(header.value.split(';').map((part) => part.trim().split(/\s+/)).map(([name, ...values]) => [name, values]));
}

test('the web site may frame the miniapps site it opens miniapps from (#858)', () => {
  assert.ok(siteCsp()['frame-src'].includes(miniappsFrameSource(MONKY_MINIAPPS_URL)),
    'vercel.json frame-src must follow MONKY_MINIAPPS_URL');
});

test('the web site itself is never framed, and runs no script from the miniapps site', () => {
  const csp = siteCsp();
  assert.deepEqual(csp['frame-ancestors'], ["'none'"]);
  assert.ok(!csp['script-src'].some((source) => source.includes('miniapps')));
});

test('a miniapps URL becomes the CSP source of every document it serves', () => {
  assert.equal(miniappsFrameSource('https://monky-miniapps.vercel.app/'), 'https://monky-miniapps.vercel.app');
  assert.equal(miniappsFrameSource('https://{id}.miniapps.example.com/'), 'https://*.miniapps.example.com');
  assert.throws(() => miniappsFrameSource('https://miniapps.{id}.example.com/'));
});

test('the site functions compile as the CommonJS they import, as Vercel builds them (#858)', () => {
  const entries = ['link-preview.ts', 'invite.ts'].map((file) => path.join(root, 'api', file));
  const program = ts.createProgram(entries, {
    module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext,
    target: ts.ScriptTarget.ES2022, strict: true, skipLibCheck: true, noEmit: true,
  });
  const errors = ts.getPreEmitDiagnostics(program).map((diagnostic) =>
    ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
  assert.deepEqual(errors, [], 'an ESM function cannot import the extensionless CommonJS it reuses');
  for (const entry of entries) assert.equal(program.getSourceFile(entry).impliedNodeFormat, ts.ModuleKind.CommonJS, entry);
});

function invitePage(url) {
  const source = fs.readFileSync(path.join(root, 'api', 'invite.ts'), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', outputText)(require, module, module.exports);
  return module.exports.GET(new Request(url));
}

const meta = (html, key) => html.match(new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)"`))?.[1];

test('an invitation link shows the server name and message in chat apps, and nothing else about the server', async () => {
  const invite = { v: 1, host: 'invite-fixture.test', port: 4321, name: 'Sala do Zé', password: 'fixture-password' };
  for (const [language, message, image] of [
    ['pt-BR', 'Convite para um servidor no Monky. Só falta você!', 'pt'],
    ['en', 'Invitation to a server on Monky. We&#39;re just missing you!', 'en'],
  ]) {
    const link = new URL(createServerInviteLink(invite, language));
    const response = invitePage(link.origin + link.pathname);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/html; charset=utf-8$/);
    assert.equal(meta(html, 'og:title'), invite.name);
    assert.equal(meta(html, 'og:description'), message);
    assert.equal(meta(html, 'og:image'), `${link.origin}/previa/${image}.jpg`);
    assert.equal(meta(html, 'og:url'), undefined, 'an app that opens og:url would lose the invitation');
    assert.ok(!html.includes(invite.host) && !html.includes(invite.password) && !link.pathname.includes(invite.password));
  }
});

test('the name in an invitation address never becomes markup, and an unreadable one is left out', async () => {
  const link = new URL(createServerInviteLink({ v: 1, host: 'a.test', port: 1, name: '"><script>alert(1)</script>' }));
  const html = await invitePage(link.origin + link.pathname).text();
  assert.equal(html.match(/<script/g).length, 1, 'only the page own script');
  assert.ok(html.includes('&#60;script&#62;'));
  for (const pathname of ['/convite/', '/convite/%FF', '/convite/a/b']) {
    assert.equal(meta(await invitePage(link.origin + pathname).text(), 'og:title'), 'Convite para um servidor no Monky', pathname);
  }
});

test('opening an invitation address hands the whole invitation to the website', async () => {
  const invite = { v: 1, host: 'invite-fixture.test', port: 4321, name: 'Sala do Zé', password: 'fixture-password' };
  for (const language of ['pt-BR', 'en']) {
    const link = new URL(createServerInviteLink(invite, language));
    const html = await invitePage(link.origin + link.pathname).text();
    const script = html.match(/<script src="([^"]+)"/)[1];
    const anchor = { href: html.match(/<a id="open" href="([^"]+)"/)[1] };
    let destination;
    vm.runInNewContext(fs.readFileSync(path.join(root, 'apps', 'client', 'web', script), 'utf8'), {
      document: { getElementById: (id) => id === 'open' ? anchor : null },
      location: { hash: link.hash, replace: (url) => { destination = url; } },
    });
    assert.equal(new URL(destination).hostname, 'monkyorg.github.io');
    assert.equal(destination.includes('/en/'), language === 'en');
    assert.deepEqual(parseServerInviteLink(destination), { ok: true, invite });
  }
});

test('WhatsApp receives the square image, and every other app the wide one', () => {
  const images = config.rewrites.filter((rule) => rule.source.startsWith('/previa/'));
  const [whatsapp, others] = images;
  assert.equal(images.length, 2);
  assert.equal(whatsapp.source, others.source);
  const agent = new RegExp(`^${whatsapp.has[0].value}$`);
  assert.ok(agent.test('WhatsApp/2.23.20.0') && !agent.test('Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)'));
  assert.equal(others.has, undefined);
  const web = path.join(root, 'apps', 'client', 'web');
  for (const language of ['pt', 'en']) {
    for (const { destination } of images) assert.ok(fs.existsSync(path.join(web, destination.replace(':language', language))));
    assert.ok(!fs.existsSync(path.join(web, 'previa', `${language}.jpg`)), 'a real file would win over the rewrites');
  }
});