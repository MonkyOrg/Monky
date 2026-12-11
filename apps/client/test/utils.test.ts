/**
 * Testes Unitários do Client (@monky/client)
 * Cobre utilitários de formatação, escape de HTML, parser de Markdown seguro,
 * ícones/tamanhos de anexos e o barramento de eventos (EventBus).
 */

import { escapeHtml, html, trustedHtml } from '../src/renderer/utils/html';
import { renderMarkdown } from '../src/renderer/utils/markdown';
import { serverMentionMatcher } from '@monky/client-core';
import { MentionMatcher, compareReleaseVersions as compareVersions, type UserSummary } from '@monky/shared';
import { formatBytes, fileIconName, resolveAttachmentUrl } from '../src/renderer/utils/attachment';
import { avatarFileExtension, DEFAULT_AVATAR_URL, resolveAvatarUrl, resolveImageUrl, toAbsoluteServerIconUrl } from '../src/renderer/utils/avatar';
import { EventBus } from '../src/renderer/core/EventBus';
import { normalizeSearchString, matchesSearch } from '../src/renderer/utils/search';
import { feedUrlForTag, isNewer, pickBestRelease } from '../src/main/updateVersions';
import { extractStickerIds, stickerToken, stripStickerTokens } from '../src/renderer/utils/stickers';
import { buildCodeMessage, indentEdit } from '../src/renderer/views/CodeBlockModal';
import { isSafeServerId, migrateLegacyServerData, serverDataDirFor } from '../src/main/serverDataDir';
import { createActiveProxy, silentBus } from '../src/renderer/core/activeProxy';
import { createChatStore, setActiveChatStore, chatStore } from '../src/renderer/stores/chatStore';
import { createServerStore as createMentionServerStore } from '../src/renderer/stores/serverStore';
import { appEvents } from '../src/renderer/core/EventBus';
import { isLocalHostname, isPublicAddress } from '../src/main/net/addressPolicy';
import fs from 'fs';
import os from 'os';
import path from 'path';

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    console.log(`  ✔ ${message}`);
    passed++;
  } else {
    console.error(`  ❌ FALHOU: ${message}`);
    failed++;
  }
}

function runTests() {
  console.log('=== Início dos Testes Unitários de @monky/client ===\n');

  // 1. escapeHtml
  console.log('--- Testando escapeHtml ---');
  assert(escapeHtml(null) === '', 'escapeHtml(null) retorna string vazia');
  assert(escapeHtml(undefined) === '', 'escapeHtml(undefined) retorna string vazia');
  assert(escapeHtml('') === '', 'escapeHtml("") retorna string vazia');
  assert(escapeHtml('Hello World') === 'Hello World', 'Texto simples sem caracteres especiais permanece idêntico');
  assert(
    escapeHtml('<script>alert("xss") & \'test\'</script>') ===
      '&lt;script&gt;alert(&quot;xss&quot;) &amp; &#039;test&#039;&lt;/script&gt;',
    'Caracteres perigosos (<, >, &, ", \') são escapados corretamente'
  );

  // Template que escapa por padrão (#490)
  console.log('\n--- Testando html`` (escape por padrão) ---');
  assert(html`<img src="${'" onerror="alert(1)" x="'}">`.toString()
    === '<img src="&quot; onerror=&quot;alert(1)&quot; x=&quot;">', 'Valor em atributo não fecha as aspas');
  assert(html`<p>${'<img src=x onerror=alert(1)>'}</p>`.toString() === '<p>&lt;img src=x onerror=alert(1)&gt;</p>',
    'Texto com marcação entra como texto');
  const listItem = (label: string) => html`<li>${label}</li>`;
  assert(html`<ul>${['<a>', 'b'].map(listItem)}</ul>`.toString() === '<ul><li>&lt;a&gt;</li><li>b</li></ul>',
    'Templates aninhados e listas entram como marcação, sem vírgulas');
  assert(html`${null}${undefined}|${0}|${false}`.toString() === '|0|false', 'null e undefined somem; número e booleano viram texto');
  assert(html`<b>${trustedHtml('<i>ok</i>')}</b>`.toString() === '<b><i>ok</i></b>', 'trustedHtml mantém marcação já segura');
  assert(`<div>${html`<b>${'&'}</b>`}</div>` === '<div><b>&amp;</b></div>', 'Dentro de template comum, vira a própria marcação');

  // Endereços vindos do servidor (#490)
  console.log('\n--- Testando resolveAvatarUrl (#490) ---');
  const callBase = 'http://call.example:3000';
  assert(resolveAvatarUrl('/avatars/srv-1f2e.png', callBase) === `${callBase}/avatars/srv-1f2e.png`,
    'Avatar do servidor resolve contra a base informada (a do servidor da chamada)');
  assert(resolveAvatarUrl('/avatars/1f2e.png', '') === DEFAULT_AVATAR_URL, 'Sem servidor, caminho relativo vira o avatar padrão');
  for (const hostile of ['x" onerror="alert(1)', '/avatars/x" onerror="alert(1)', 'https://cdn.example/a"b.png',
    'http://a"b/x.png', "https://cdn.example/a'b.png", 'javascript:alert(1)', 'file:///C:/Users/x/foto.png',
    'data:image/png;base64,AA" onerror="x', 'data:text/html;base64,PHA+', '/assets/Logo.png']) {
    assert(resolveAvatarUrl(hostile, callBase) === DEFAULT_AVATAR_URL, `Recusa ${hostile}`);
  }
  assert(resolveAvatarUrl('https://cdn.example/a.png?v=2', callBase) === 'https://cdn.example/a.png?v=2', 'URL web válida passa intacta');
  assert(resolveAvatarUrl('data:image/png;base64,iVBORw0KGgo=', callBase) === 'data:image/png;base64,iVBORw0KGgo=',
    'Imagem embutida pelo app passa');
  assert(resolveAvatarUrl(DEFAULT_AVATAR_URL, callBase) === DEFAULT_AVATAR_URL, 'O próprio avatar padrão (SVG) passa');
  assert(resolveAvatarUrl(null, callBase) === DEFAULT_AVATAR_URL && resolveAvatarUrl('  ', callBase) === DEFAULT_AVATAR_URL,
    'Avatar ausente vira o padrão');

  console.log('\n--- Testando resolveImageUrl e ícones salvos (#490, R-COMMUNITY-11) ---');
  assert(resolveImageUrl('/avatars/capa-1.png', callBase) === `${callBase}/avatars/capa-1.png`,
    'Imagem do servidor resolve contra a base do servidor que a enviou');
  // Concatenada à base, "@host" virava usuário e senha de uma URL que apontava para outro servidor.
  for (const hostile of ['@tracker.example/pixel.png', '/attachments/a.png', '/../../segredo.png', 'javascript:alert(1)', null, '']) {
    assert(resolveImageUrl(hostile, callBase) === null, `Imagem recusa ${String(hostile)}, sem trocar por silhueta`);
  }
  assert(toAbsoluteServerIconUrl('a.test', 5101, ' /avatars/icone.png ') === 'http://a.test:5101/avatars/icone.png',
    'O ícone salvo de um servidor resolve contra o próprio servidor');
  assert(toAbsoluteServerIconUrl('a.test', 5101, 'https://cdn.example/icone.png') === 'https://cdn.example/icone.png',
    'Um ícone já absoluto continua igual');
  for (const hostile of ['@tracker.example/icone.png', '/etc/passwd', 'file:///C:/icone.png', '  ']) {
    assert(toAbsoluteServerIconUrl('a.test', 5101, hostile) === null, `Ícone salvo recusa ${hostile}`);
  }

  console.log('\n--- Testando resolveAttachmentUrl (#490) ---');
  assert(resolveAttachmentUrl('/attachments/6f1c-9a.png', callBase) === `${callBase}/attachments/6f1c-9a.png`,
    'Anexo do servidor resolve contra a base');
  assert(resolveAttachmentUrl('/attachments/6f1c.png', '') === '', 'Sem conexão não há endereço');
  for (const hostile of ['x" onerror="alert(1)', '/attachments/a" onerror="b', 'https://evil.example/a.png',
    'file:///C:/Users/x/segredo.txt', '/attachments/../../segredo', 'data:image/png;base64,AA==', null]) {
    assert(resolveAttachmentUrl(hostile, callBase) === '', `Anexo recusa ${String(hostile)}`);
  }

  // 2. formatBytes
  console.log('\n--- Testando formatBytes ---');
  assert(formatBytes(0) === '0 B', '0 bytes retorna "0 B"');
  assert(formatBytes(-10) === '0 B', 'Bytes negativos retornam "0 B"');
  assert(formatBytes(500) === '500 B', '500 bytes retorna "500 B"');
  assert(formatBytes(1024) === '1 KB', '1024 bytes retorna "1 KB"');
  assert(formatBytes(1536) === '1.5 KB', '1536 bytes retorna "1.5 KB"');
  assert(formatBytes(1048576) === '1 MB', '1048576 bytes retorna "1 MB"');
  assert(formatBytes(5242880) === '5 MB', '5242880 bytes retorna "5 MB"');
  assert(formatBytes(1073741824) === '1 GB', '1073741824 bytes retorna "1 GB"');

  // 3. fileIconName
  console.log('\n--- Testando fileIconName ---');
  assert(fileIconName('image', 'image/png', 'foto.png') === 'image', 'Imagens retornam ícone "image"');
  assert(fileIconName('video', 'video/mp4', 'video.mp4') === 'movie', 'Vídeos retornam ícone "movie"');
  assert(fileIconName('file', 'audio/mpeg', 'audio.mp3') === 'audio_file', 'Áudios retornam ícone "audio_file"');
  assert(fileIconName('file', 'application/pdf', 'doc.pdf') === 'picture_as_pdf', 'PDFs retornam "picture_as_pdf"');
  assert(fileIconName('file', 'application/zip', 'archive.zip') === 'folder_zip', 'Arquivos compactados retornam "folder_zip"');
  assert(fileIconName('file', 'application/msword', 'doc.docx') === 'description', 'Documentos de texto retornam "description"');
  assert(fileIconName('file', 'text/csv', 'planilha.xlsx') === 'table_chart', 'Planilhas retornam "table_chart"');
  assert(fileIconName('file', 'text/plain', 'script.ts') === 'code', 'Arquivos de código retornam "code"');
  assert(fileIconName('file', 'application/octet-stream', 'desconhecido.bin') === 'draft', 'Arquivos desconhecidos retornam "draft"');

  // 4. renderMarkdown (Segurança & Formatação)
  console.log('\n--- Testando renderMarkdown ---');
  assert(renderMarkdown('') === '', 'String vazia retorna string vazia');

  // Prevenção contra injeção de HTML/XSS
  const xssTest = renderMarkdown('<img src=x onerror=alert(1)>');
  assert(!xssTest.includes('<img'), 'Tags HTML cruas não são interpretadas');
  assert(xssTest.includes('&lt;img'), 'Tags HTML cruas são escapadas');

  // Headers
  const h1Test = renderMarkdown('# Título 1');
  assert(h1Test.includes('<h1 class="md-h md-h1">Título 1</h1>'), 'Header H1 formatado');

  const h2Test = renderMarkdown('## Título 2');
  assert(h2Test.includes('<h2 class="md-h md-h2">Título 2</h2>'), 'Header H2 formatado');

  // Negrito e Itálico
  const boldTest = renderMarkdown('Texto **negrito** e *itálico*');
  assert(boldTest.includes('<strong>negrito</strong>'), 'Negrito formatado');
  assert(boldTest.includes('<em>itálico</em>'), 'Itálico formatado');

  // Strike-through
  const strikeTest = renderMarkdown('~~riscado~~');
  assert(strikeTest.includes('<del>riscado</del>'), 'Riscado formatado');

  // Código inline e bloco de código
  const codeTest = renderMarkdown('Use `npm install` no terminal');
  assert(codeTest.includes('<code class="md-inline-code">npm install</code>'), 'Código inline formatado');

  const blockCodeTest = renderMarkdown('```\nconsole.log("monky");\n```');
  assert(
    blockCodeTest.includes('<pre class="md-codeblock"><code class="hljs">console.log(&quot;monky&quot;);</code></pre>'),
    'Bloco de código formatado e escapado'
  );

  // Links seguros
  const linkTest = renderMarkdown('[Site Oficial](https://monky.chat)');
  assert(linkTest.includes('<a href="https://monky.chat" class="md-link" data-external-link="https://monky.chat">Site Oficial</a>'), 'Links Markdown formatados');

  const bareUrlTest = renderMarkdown('Visite https://monky.chat hoje');
  assert(bareUrlTest.includes('<a href="https://monky.chat" class="md-link" data-external-link="https://monky.chat">https://monky.chat</a>'), 'URLs soltas transformadas em link seguro');
  for (const [source, url, label] of [
    ['(https://monky.chat/docs).', 'https://monky.chat/docs', 'https://monky.chat/docs'],
    ['www.monky.chat', 'https://www.monky.chat', 'www.monky.chat'],
    ['https://monky.chat?q=1&lang=pt', 'https://monky.chat?q=1&amp;lang=pt', 'https://monky.chat?q=1&amp;lang=pt'],
    ['https://monky.chat/a(b)', 'https://monky.chat/a(b)', 'https://monky.chat/a(b)'],
    ['**https://monky.chat**', 'https://monky.chat', 'https://monky.chat'],
    ['Primeira linha\nhttps://monky.chat', 'https://monky.chat', 'https://monky.chat'],
  ]) {
    assert(renderMarkdown(source).includes(`<a href="${url}" class="md-link" data-external-link="${url}">${label}</a>`),
      `Link automático preserva endereço e rótulo: ${source}`);
  }
  assert(renderMarkdown('**https://monky.chat**').includes('<strong><a'), 'Link automático preserva a formatação ao redor');
  for (const source of ['`https://monky.chat`', '```\nhttps://monky.chat\n```', 'https://', 'www.', 'javascript:alert(1)', 'file:///tmp/test']) {
    assert(!renderMarkdown(source).includes('<a '), `Código, URL incompleta e protocolo não permitido permanecem texto: ${source}`);
  }
  assert((renderMarkdown('[https://monky.chat](https://example.invalid)').match(/<a /g) ?? []).length === 1,
    'Links criados pelo formulário não ganham links aninhados');
  for (const [source, visible] of [
    ['https\\://monky.chat', 'https://monky.chat'],
    ['www\\.monky.chat', 'www.monky.chat'],
    ['**https\\://monky.chat**', 'https://monky.chat'],
  ]) {
    const rendered = renderMarkdown(source);
    assert(!rendered.includes('<a ') && rendered.includes(visible) && !rendered.includes('\\'),
      'Remover link mantém o endereço visível sem recriar o link');
  }
  assert(renderMarkdown('`https\\://monky.chat`').includes('https\\://monky.chat'), 'Escapes dentro de código permanecem literais');

  // Menções
  const mentionTest = renderMarkdown('Olá @Murilo!', { currentNickname: 'Murilo' });
  assert(mentionTest.includes('<span class="chat-mention chat-mention-me">@Murilo</span>'), 'Menção ao próprio usuário recebe classe destacada');

  const mentionOtherTest = renderMarkdown('Olá @Carlos!', { currentNickname: 'Murilo', mentions: new MentionMatcher(['Carlos', 'Murilo']) });
  assert(mentionOtherTest.includes('<span class="chat-mention">@Carlos</span>'), 'Menção a outros usuários recebe classe de menção');

  // O destaque segue a mesma regra do som, do badge e do servidor (R-SHELL-6, R-CHAT-9).
  const members = new MentionMatcher(['Lu', 'Lucas', 'Ana', 'Ana Paula', '$ara', 'A&B'], { everyone: true });
  const spans = (source: string) => [...renderMarkdown(source, { currentNickname: 'Lu', mentions: members })
    .matchAll(/<span class="chat-mention( chat-mention-me)?">([^<]*)<\/span>/g)].map(match => `${match[1] ? 'me:' : ''}${match[2]}`);
  assert(spans('@Lucas, vem cá').join() === '@Lucas', 'Apelido que começa outro não destaca a pessoa errada');
  assert(spans('falem com @Ana Paula').join() === '@Ana Paula', 'O apelido mais longo vence');
  assert(spans('**@lu** e (@ana)').join() === 'me:@Lu,@Ana', 'Menção em negrito e entre parênteses é destacada');
  assert(renderMarkdown('**@Lu**', { currentNickname: 'Lu', mentions: members })
    .includes('<strong><span class="chat-mention chat-mention-me">@Lu</span></strong>'), 'Negrito envolve a menção destacada');
  assert(spans('`@Lu` lu@exemplo.com site.com/@Lu contato@todos.com.br').length === 0, 'Código, e-mail e endereço não destacam ninguém');
  assert(spans('bom dia @todos').join() === 'me:@todos', '@todos é destacado para quem lê');
  assert(spans('@$ara e @A&B').join() === '@$ara,@A&amp;B', 'Caracteres especiais no apelido são exibidos uma vez e escapados');
  assert(spans('[@Lucas](https://monky.chat)').join() === '@Lucas', 'Menção no texto de um link é destacada como no servidor');
  for (const source of ['@Lucas @Lu', '**@ana paula** `@Lu`', '> @todos\n- @Ana\n# @Lu', '```\n@Lu\n```\n@Lucas', 'x@Lu (@Lu)']) {
    assert(spans(source).length === members.find(source).length, `O destaque mostra exatamente as menções que a regra encontra: ${source}`);
  }
  assert(spans('_@Lu_ e __@Lucas__').join() === 'me:@Lu,@Lucas' && renderMarkdown('_@Lu_', { currentNickname: 'Lu', mentions: members })
    .includes('<em><span class="chat-mention chat-mention-me">@Lu</span></em>'), 'Itálico e negrito com _ envolvem a menção destacada');

  // Um link Markdown mantém endereço, classe e rótulo com menção ou código no endereço, que nunca vira marcação ali.
  for (const [source, href, label] of [
    ['[perfil](https://exemplo.com/(@Lucas)/x)', 'https://exemplo.com/(@Lucas', 'perfil'],
    ["[perfil](https://exemplo.com/'@todos)", 'https://exemplo.com/&#039;@todos', 'perfil'],
    ['[x](https://a.com/`code`)', 'https://a.com/`code`', 'x'],
    ['[x](https://a.com/```y```)', 'https://a.com/```y```', 'x'],
  ]) {
    const rendered = renderMarkdown(source, { currentNickname: 'Lu', mentions: members });
    assert(rendered.includes(`<a href="${href}" class="md-link" data-external-link="${href}">${label}</a>`)
      && !/chat-mention|<code|md-code/.test(rendered), `Link com menção ou código no endereço mantém endereço, classe e rótulo: ${source}`);
  }
  const splitLink = renderMarkdown('[a](https://x.com/\n"@Lucas")', { currentNickname: 'Lu', mentions: members });
  assert(!splitLink.includes('<a ') && splitLink.includes('<span class="chat-mention">@Lucas</span>'),
    'Um endereço que continua na linha seguinte não vira link e a menção ali segue destacada, como no aviso');
  const forged = renderMarkdown('@Lu \u0000MN0\u0000 \u0000CB0\u0000 \u0000IC0\u0000 \u0000AL0\u0000', { currentNickname: 'Lu', mentions: members });
  assert((forged.match(/<span class="chat-mention/g) ?? []).length === 1 && !/md-code|<code|<a |undefined/.test(forged)
    && forged.includes('\uFFFDMN0\uFFFD'), 'NUL digitado não forja menção, código nem link');

  // O som e o badge usam todos os membros conhecidos, o próprio leitor e o @todos só quando o servidor permite.
  const mentionServer = createMentionServerStore();
  mentionServer.bus = new EventBus();
  const reader: UserSummary = { id: 'reader', clientId: 'reader-device', nickname: 'Lu', status: 'ONLINE', joinedAt: 1 };
  const offline: UserSummary = { ...reader, id: 'offline', clientId: 'offline-device', nickname: 'Lucas', status: 'DISCONNECTED' };
  const mentionDetails = { id: 'mentions', name: 'Mentions', createdAt: 1, channels: [], members: [reader], knownMembers: [offline], maxUsers: 10, voiceStates: {} };
  mentionServer.setServerDetails(mentionDetails, reader);
  const cue = serverMentionMatcher(mentionServer);
  assert(!cue.mentions('@Lucas, olha', 'Lu') && cue.mentions('oi @lu!', 'Lu') && cue.mentions('bom dia @todos', 'Lu'),
    'O aviso de menção só toca para o apelido inteiro do leitor e para @todos');
  mentionServer.setServerDetails({ ...mentionDetails, allowEveryoneMention: false }, reader);
  assert(!serverMentionMatcher(mentionServer).mentions('bom dia @todos', 'Lu'), '@todos não avisa quando o servidor desligou a menção');

  // Os mesmos nomes do servidor, só de membros: "@Lucas Bot" menciona o Lucas, com o bot online ou não.
  const lucasMember: UserSummary = { ...reader, id: 'lucas', clientId: 'lucas-device', nickname: 'Lucas' };
  const lucasBot: UserSummary = { ...reader, id: 'lucas-bot', clientId: 'bot-lucas-bot', nickname: 'Lucas Bot', isBot: true };
  mentionServer.setServerDetails({ ...mentionDetails, members: [lucasMember, lucasBot], knownMembers: [lucasMember] }, lucasMember);
  const withBot = serverMentionMatcher(mentionServer);
  assert(mentionServer.knownMembers.has(lucasBot.id) && withBot.mentions('@Lucas Bot toca a próxima', 'Lucas')
    && renderMarkdown('@Lucas Bot toca', { currentNickname: 'Lucas', mentions: withBot })
      .includes('<span class="chat-mention chat-mention-me">@Lucas</span> Bot'),
  'Um bot online não é mencionável: "@Lucas Bot" avisa e destaca o Lucas, como no servidor');
  mentionServer.removeMember(lucasBot.id);
  assert(serverMentionMatcher(mentionServer).mentions('@Lucas Bot toca a próxima', 'Lucas'),
    'Depois que o bot sai, a mesma mensagem continua mencionando o Lucas');

  // 5. EventBus
  console.log('\n--- Testando EventBus ---');
  const bus = new EventBus<{ 'test.event': { foo: string }; 'multi.event': null }>();
  let callCount = 0;
  const received: Array<{ foo: string }> = [];

  const unsubscribe = bus.on('test.event', (data) => {
    callCount++;
    received.push(data);
  });

  bus.emit('test.event', { foo: 'bar' });
  assert(callCount === 1, 'Listener executado uma vez no emit');
  assert(received[0]?.foo === 'bar', 'Payload transmitido corretamente');

  // Testando unsubscribe
  unsubscribe();
  bus.emit('test.event', { foo: 'baz' });
  assert(callCount === 1, 'Listener NÃO é executado após chamar unsubscribe');

  // Testando múltiplos listeners
  let l1 = 0;
  let l2 = 0;
  bus.on('multi.event', () => { l1++; });
  bus.on('multi.event', () => { l2++; });
  bus.emit('multi.event', null);
  assert(l1 === 1 && l2 === 1, 'Múltiplos listeners no mesmo evento são invocados');

  // 6. matchesSearch & normalizeSearchString (#288)
  console.log('\n--- Testando matchesSearch (#288) ---');
  assert(normalizeSearchString('Fáustão - Ô louco meu!') === 'faustao - o louco meu!', 'normalizeSearchString remove diacríticos e converte para minúsculas');
  assert(matchesSearch('Faustão - Ô louco meu', 'faustao'), 'matchesSearch encontra substring ignorando acento');
  assert(matchesSearch('Faustão - Ô louco meu', 'LOUCO'), 'matchesSearch é case-insensitive');
  assert(matchesSearch('Airhorn (Meme #1)', 'airhorn 1'), 'matchesSearch ignora caracteres especiais e pontuação');
  assert(matchesSearch('Galinha Pintadinha', 'pintadinha galinha'), 'matchesSearch combina múltiplos tokens fora de ordem');
  assert(matchesSearch('Som de Tambor', ''), 'Busca vazia retorna true');
  assert(!matchesSearch('Som de Tambor', 'buzina'), 'Busca não correspondente retorna false');

  // 7. SettingsStore Persistência (#325)
  console.log('\n--- Testando SettingsStore Persistência (#325) ---');
  const storageMap = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (key: string) => storageMap.get(key) ?? null,
    setItem: (key: string, val: string) => storageMap.set(key, String(val)),
    removeItem: (key: string) => storageMap.delete(key),
    clear: () => storageMap.clear(),
  };

  const { SettingsStore } = require('../src/renderer/stores/settingsStore');
  const store1 = new SettingsStore();

  // Define várias configurações incluindo atalhos, minimização e updates beta
  store1.minimizeToTrayOnClose = false;
  store1.updateBetaChannel = true;
  store1.askShutdownOnLastLeave = false;
  store1.soundboardVolume = 42;
  store1.soundboardMuted = true;
  store1.soundboardFolderPath = 'C:\\Sons';
  store1.soundboardShortcuts = {
    Airhorn: { accelerator: 'CommandOrControl+Alt+A', display: 'Ctrl + Alt + A' },
  };
  store1.keybindShortcuts = {
    toggle_mute: { accelerator: 'CommandOrControl+Shift+M', display: 'Ctrl + Shift + M' },
    toggle_deafen: { accelerator: 'CommandOrControl+Shift+D', display: 'Ctrl + Shift + D' },
  };
  store1.soundboardViewMode = 'list';
  store1.inputMode = 'push_to_talk';
  store1.pttKey = { code: 'Mouse4', display: 'Mouse 4 (Lateral Traseiro)', keyType: 'mouse', mouseButton: 4 };
  store1.pttReleaseDelay = 350;
  store1.pttSoundCue = false;
  store1.isMuted = true;
  store1.isDeafened = true;
  store1.chatMessageSoundEnabled = false;
  store1.chatMessageSoundMentionsOnly = true;
  store1.setServerChatSoundOverride('srv-1', 'none');
  store1.setChannelChatSoundOverride('chan-1', 'all');

  store1.save();

  assert(storageMap.has('monky_settings'), 'monky_settings foi salvo no localStorage');

  const rawJson = JSON.parse(storageMap.get('monky_settings')!);
  assert(rawJson.soundboardViewMode === 'list', 'soundboardViewMode serializado no JSON');
  assert(rawJson.inputMode === 'push_to_talk', 'inputMode serializado no JSON');
  assert(rawJson.pttKey?.code === 'Mouse4', 'pttKey serializado no JSON');
  assert(rawJson.pttReleaseDelay === 350, 'pttReleaseDelay serializado no JSON');
  assert(rawJson.pttSoundCue === false, 'pttSoundCue serializado no JSON');
  assert(rawJson.isMuted === true, 'isMuted serializado no JSON (#358)');
  assert(rawJson.isDeafened === true, 'isDeafened serializado no JSON (#358)');
  assert(rawJson.keybindShortcuts?.toggle_mute?.accelerator === 'CommandOrControl+Shift+M', 'keybindShortcuts serializado no JSON');
  assert(rawJson.soundboardShortcuts?.Airhorn?.accelerator === 'CommandOrControl+Alt+A', 'soundboardShortcuts serializado no JSON');
  assert(rawJson.minimizeToTrayOnClose === false, 'minimizeToTrayOnClose serializado no JSON');
  assert(rawJson.updateBetaChannel === true, 'updateBetaChannel serializado no JSON');

  // Cria uma nova instância para simular reabertura / reload da aplicação
  const store2 = new SettingsStore();
  assert(store2.soundboardViewMode === 'list', 'soundboardViewMode restaurado com sucesso');
  assert(store2.inputMode === 'push_to_talk', 'inputMode restaurado com sucesso');
  assert(store2.pttKey?.code === 'Mouse4' && store2.pttKey?.display === 'Mouse 4 (Lateral Traseiro)', 'pttKey restaurado com sucesso');
  assert(store2.pttReleaseDelay === 350, 'pttReleaseDelay restaurado com sucesso');
  assert(store2.pttSoundCue === false, 'pttSoundCue restaurado com sucesso');
  assert(store2.isMuted === true, 'isMuted restaurado com sucesso (#358)');
  assert(store2.isDeafened === true, 'isDeafened restaurado com sucesso (#358)');
  assert(store2.minimizeToTrayOnClose === false, 'minimizeToTrayOnClose restaurado com sucesso');
  assert(store2.updateBetaChannel === true, 'updateBetaChannel restaurado com sucesso');
  assert(store2.askShutdownOnLastLeave === false, 'askShutdownOnLastLeave restaurado com sucesso');
  assert(store2.soundboardVolume === 42, 'soundboardVolume restaurado com sucesso');
  assert(store2.soundboardMuted === true, 'soundboardMuted restaurado com sucesso');
  assert(store2.soundboardFolderPath === 'C:\\Sons', 'soundboardFolderPath restaurado com sucesso');
  assert(store2.soundboardShortcuts['Airhorn']?.display === 'Ctrl + Alt + A', 'soundboardShortcuts restaurado com sucesso');
  assert(store2.keybindShortcuts['toggle_mute']?.display === 'Ctrl + Shift + M', 'keybindShortcuts (toggle_mute) restaurado com sucesso');
  assert(store2.keybindShortcuts['toggle_deafen']?.display === 'Ctrl + Shift + D', 'keybindShortcuts (toggle_deafen) restaurado com sucesso');
  assert(store2.chatMessageSoundEnabled === false, 'chatMessageSoundEnabled restaurado com sucesso');
  assert(store2.chatMessageSoundMentionsOnly === true, 'chatMessageSoundMentionsOnly restaurado com sucesso');
  assert(store2.getServerChatSoundOverride('srv-1') === 'none', 'serverChatSoundOverride restaurado com sucesso');
  assert(store2.getChannelChatSoundOverride('chan-1') === 'all', 'channelChatSoundOverride restaurado com sucesso');

  // 8. VoiceStore Mute Persistence & Reset Resilience (#358)
  console.log('\n--- Testando VoiceStore Mute Universal (#358) ---');
  const { VoiceStore } = require('../src/renderer/stores/voiceStore');
  const voice = new VoiceStore();
  voice.setMuted(true);
  voice.setDeafened(true);
  assert(voice.isMuted === true, 'voiceStore.isMuted é true');
  assert(voice.isDeafened === true, 'voiceStore.isDeafened é true');
  assert(voice.getEffectiveMuted() === true, 'voiceStore.getEffectiveMuted() é true');

  // Ao chamar reset (ex: sair da sala, reconectar, mudar de servidor), o mute NÃO pode ser perdido
  voice.reset();
  assert(voice.isMuted === true, 'voiceStore.reset() NÃO desmuta o microfone do usuário (#358)');
  assert(voice.isDeafened === true, 'voiceStore.reset() NÃO desensurdece o áudio do usuário (#358)');
  assert(voice.getEffectiveMuted() === true, 'voiceStore.getEffectiveMuted() permanece true após reset');

  // Testa sanitização de valor inválido para soundboardViewMode e inputMode
  storageMap.set('monky_settings', JSON.stringify({
    soundboardViewMode: 'invalid_mode',
    inputMode: 'invalid_input_mode',
    pttReleaseDelay: -50,
    userVolumes: {
      'sess-1': 75,
      'sess-2': 150,
      'sess-3': -20,
      'sess-4': 250,
    },
    screenAudioVolumes: {
      'sess-screen': 100,
    },
  }));
  const store3 = new SettingsStore();
  assert(store3.soundboardViewMode === 'grid', 'soundboardViewMode inválido é sanitizado para fallback "grid"');
  assert(store3.inputMode === 'voice_activity', 'inputMode inválido é sanitizado para fallback "voice_activity"');
  assert(store3.pttReleaseDelay === 0, 'pttReleaseDelay negativo é sanitizado para mínimo 0');
  assert(store3.getUserVolume('sess-1') === 75, 'Volume de usuário 75% lido corretamente');
  assert(store3.getUserVolume('sess-2') === 150, 'Volume de usuário 150% (amplificado) lido corretamente');
  assert(store3.getUserVolume('sess-3') === 0, 'Volume de usuário < 0% clamped para 0%');
  assert(store3.getUserVolume('sess-4') === 200, 'Volume de usuário > 200% clamped para 200%');
  assert(store3.getScreenAudioVolume('sess-screen') === 100, 'Volume de screen audio 100% lido corretamente');

  store3.setUserVolume('sess-test', 80);
  assert(store3.getUserVolume('sess-test') === 80, 'setUserVolume aceita 80%');
  store3.setUserVolume('sess-test-amp', 175);
  assert(store3.getUserVolume('sess-test-amp') === 175, 'setUserVolume aceita 175% (amplificado)');
  store3.setUserVolume('sess-test-overflow', 250);
  assert(store3.getUserVolume('sess-test-overflow') === 200, 'setUserVolume 250% é clamped para 200%');

  // Volume dos miniapps: salvo por bot, na mesma faixa da transmissão de tela
  assert(store3.getMiniappVolume('bot-a') === 100, 'Miniapp sem volume salvo começa em 100%');
  store3.setMiniappVolume('bot-a', 40.4);
  store3.setMiniappVolume('bot-b', 260);
  assert(store3.getMiniappVolume('bot-a') === 40, 'setMiniappVolume arredonda e guarda o volume do bot');
  assert(store3.getMiniappVolume('bot-b') === 200, 'setMiniappVolume limita a amplificação a 200%');
  assert(JSON.parse(storageMap.get('monky_settings')!).miniappVolumes['bot-a'] === 40, 'Volume do miniapp é persistido');
  store3.setMiniappVolume('bot-b', 100);
  assert(!Object.hasOwn(store3.miniappVolumes, 'bot-b') && store3.getMiniappVolume('bot-b') === 100,
    'Voltar a 100% remove o bot dos volumes salvos');
  assert(new SettingsStore().getMiniappVolume('bot-a') === 40, 'Volume do miniapp é restaurado ao reabrir');
  for (let index = 0; index < 300; index++) store3.setMiniappVolume(`bot-${index}`, 50);
  assert(Object.keys(store3.miniappVolumes).length === 256 && store3.getMiniappVolume('bot-0') === 100 &&
    store3.getMiniappVolume('bot-299') === 50, 'Volumes de miniapps guardam apenas os 256 bots mais recentes');
  storageMap.set('monky_settings', JSON.stringify({ miniappVolumes: ['invalid'] }));
  assert(Object.keys(new SettingsStore().miniappVolumes).length === 0, 'Volumes de miniapps inválidos são descartados');

  // --- Seleção de release do atualizador automático (#354) ---
  console.log('\n--- Testando seleção de release do atualizador ---');

  // Betas eram marcadas como vN.N.N-betaNNN, com zero à esquerda, para que a
  // página de releases (que ordena pelo nome da tag) as listasse na ordem certa
  // (#338). Hoje a tag traz só `-beta` (#382), mas a comparação precisa dar
  // conta dos dois formatos: quem está numa build numerada compara a versão
  // local antiga com a nova.
  assert(compareVersions('3.0.0', '3.0.0-beta007') > 0, 'Release estável supera a própria beta');
  assert(compareVersions('3.0.0', '3.0.0-beta') > 0, 'Release estável supera a beta sem contador');
  assert(compareVersions('3.0.0-beta010', '3.0.0-beta009') > 0, 'beta010 é mais nova que beta009');
  assert(compareVersions('3.1.0-beta', '3.0.0') > 0, 'Beta de uma minor futura supera a estável atual');
  assert(
    compareVersions('3.1.2-beta', '3.1.1-beta001') > 0,
    'Quem está numa beta numerada recebe a beta seguinte, já sem contador'
  );
  assert(isNewer('3.0.0', '3.0.0-beta007'), 'Quem está na beta007 recebe a 3.0.0 final');
  assert(!isNewer('3.0.0-beta007', '3.0.0'), 'Quem está na estável não é rebaixado para uma beta antiga');

  // O feed é a pasta de assets da própria release: latest.yml fica ao lado do
  // instalador que ele descreve. Apontar o electron-updater para cá evita que
  // ele procure a release sozinho, coisa que a busca dele faz mal porque aceita
  // a primeira do canal, ainda que mais antiga que a instalada (#354).
  assert(
    feedUrlForTag('v3.1.2-beta') ===
      'https://github.com/MonkyOrg/Monky/releases/download/v3.1.2-beta',
    'feedUrlForTag aponta para a pasta de assets da release'
  );
  assert(
    feedUrlForTag('v3.1.0-beta003') ===
      'https://github.com/MonkyOrg/Monky/releases/download/v3.1.0-beta003',
    'feedUrlForTag continua servindo as tags com contador'
  );

  // A listagem da API não vem em ordem cronológica: o GitHub ordena por nome da
  // tag, então a mais nova não é necessariamente a primeira.
  const releases = [
    { tag_name: 'v3.1.0-beta001' },
    { tag_name: 'v3.0.0' },
    { tag_name: 'v3.1.2-beta' },
    { tag_name: 'v3.1.0-beta002' },
  ];
  assert(pickBestRelease(releases)?.tag_name === 'v3.1.2-beta', 'pickBestRelease escolhe a maior versão, não a primeira da lista');
  assert(
    pickBestRelease([{ tag_name: 'v9.9.9', draft: true }, { tag_name: 'v3.0.0' }])?.tag_name === 'v3.0.0',
    'pickBestRelease ignora rascunhos'
  );
  assert(pickBestRelease([{ draft: false }])=== null, 'pickBestRelease ignora entradas sem tag');
  assert(pickBestRelease([]) === null, 'pickBestRelease devolve null para lista vazia');
  assert(pickBestRelease(null) === null, 'pickBestRelease devolve null quando a resposta não é uma lista');

  // --- Figurinhas do chat (#356) ---
  // O marcador viaja dentro do texto da mensagem, então precisa ser reconhecido
  // com precisão: se sobrar no conteúdo o usuário vê "[[sticker:...]]" cru, e se
  // for reconhecido demais uma mensagem comum some do feed.
  console.log('\n--- Figurinhas do chat (#356) ---');
  const stickerId = '2f1b8c4e-0a11-4a55-9c2d-7e6f0b3a91dd';
  assert(stickerToken(stickerId) === `[[sticker:${stickerId}]]`, 'stickerToken monta o marcador esperado');
  assert(
    extractStickerIds(stickerToken(stickerId))[0] === stickerId,
    'extractStickerIds recupera o id gerado por stickerToken'
  );
  assert(
    stripStickerTokens(stickerToken(stickerId), [stickerId]) === '',
    'stripStickerTokens deixa a mensagem vazia quando só há a figurinha'
  );
  assert(
    stripStickerTokens(`olha isso ${stickerToken(stickerId)}`, [stickerId]) === 'olha isso',
    'stripStickerTokens preserva o texto digitado pelo usuário'
  );
  // Um marcador que não corresponde a nenhum anexo tem que sobreviver como texto,
  // senão quem digitasse "[[sticker:teste]]" veria a própria mensagem sumir.
  assert(
    stripStickerTokens(`olha ${stickerToken('teste')} isso`, []) === `olha ${stickerToken('teste')} isso`,
    'marcador sem anexo correspondente permanece como texto literal'
  );
  assert(
    stripStickerTokens(`${stickerToken('aaa')}${stickerToken('bbb')}`, ['aaa']) === stickerToken('bbb'),
    'stripStickerTokens remove apenas os marcadores que viraram figurinha'
  );
  assert(
    extractStickerIds(`${stickerToken('aaa')} ${stickerToken('bbb')}`).join(',') === 'aaa,bbb',
    'extractStickerIds mantém a ordem de aparição'
  );
  assert(
    extractStickerIds(`${stickerToken('aaa')} ${stickerToken('aaa')}`).length === 1,
    'extractStickerIds não repete o mesmo anexo'
  );
  assert(extractStickerIds('mensagem normal').length === 0, 'texto comum não vira figurinha');
  assert(
    stripStickerTokens('mensagem normal', []) === 'mensagem normal',
    'stripStickerTokens não altera mensagens sem marcador'
  );
  assert(
    extractStickerIds('[[sticker:id com espaco]]').length === 0,
    'ids inválidos (com espaço) são ignorados'
  );
  assert(
    extractStickerIds(`[[sticker:${'a'.repeat(65)}]]`).length === 0,
    'ids absurdamente longos são ignorados'
  );
  // O escape de HTML acontece depois; o marcador não pode abrir caminho para injeção.
  assert(
    extractStickerIds('[[sticker:<img src=x onerror=alert(1)>]]').length === 0,
    'marcador com HTML dentro não é aceito'
  );

  console.log('\n--- Blocos de código do chat (#391) ---');

  const jsBlock = renderMarkdown('```js\nconst a = 1;\n```');
  assert(jsBlock.includes('class="hljs language-javascript"'), 'Alias "js" é normalizado para "javascript"');
  assert(jsBlock.includes('md-code-copy'), 'Bloco de código traz o botão de copiar');
  assert(jsBlock.includes('hljs-keyword'), 'Código com linguagem conhecida recebe realce');

  const unknownLang = renderMarkdown('```linguagemInventada\nfoo\n```');
  assert(
    unknownLang.includes('<code class="hljs">foo</code>'),
    'Linguagem desconhecida cai no bloco sem realce'
  );

  // O realce roda sobre o texto cru; nada pode escapar como HTML de verdade.
  // O hljs quebra a tag em spans, então o que se vê é `&lt;<span>script</span>&gt;`.
  const xssBlock = renderMarkdown('```html\n<script>alert(1)</script>\n```');
  assert(!xssBlock.includes('<script>'), 'Bloco de código não deixa passar <script> executável');
  assert(xssBlock.includes('&lt;'), 'Sinais de menor dentro do código viram entidade HTML');
  assert(!xssBlock.includes('&amp;lt;'), 'Bloco de código não escapa duas vezes');

  // Regressão: o comportamento anterior de fence numa linha só continua valendo.
  const singleLineFence = renderMarkdown('```trecho```');
  assert(
    singleLineFence.includes('<code class="hljs">trecho</code>'),
    'Fence de uma linha não confunde o conteúdo com a linguagem'
  );

  const codeMessage = buildCodeMessage('python', 'print("oi")');
  assert(codeMessage.startsWith('```python\n'), 'buildCodeMessage abre o fence com a linguagem');
  const roundTrip = renderMarkdown(codeMessage);
  assert(roundTrip.includes('language-python'), 'Mensagem gerada volta como bloco Python ao renderizar');

  // Fences dentro do código quebrariam o bloco ao meio se não fossem neutralizados.
  const nestedFence = renderMarkdown(buildCodeMessage('', 'antes\n```\ndepois'));
  assert(
    (nestedFence.match(/md-codeblock/g) || []).length === 1,
    'Fence digitado dentro do código não parte a mensagem em dois blocos'
  );

  console.log('\n--- Tab no campo de código (#391) ---');

  const tabAtCursor = indentEdit('const a', 7, 7, false);
  assert(
    tabAtCursor.text === '  ' && tabAtCursor.from === 7 && !tabAtCursor.reselect,
    'Tab no cursor insere dois espaços sem reposicionar a seleção'
  );

  // Sem tratar linha inteira, o Tab apagaria o trecho selecionado.
  const tabTwoLines = indentEdit('um\ndois', 0, 6, false);
  assert(tabTwoLines.text === '  um\n  dois', 'Tab com duas linhas selecionadas indenta as duas');
  assert(tabTwoLines.reselect, 'Bloco reindentado devolve a seleção às linhas afetadas');

  // A seleção começa no meio da primeira linha: a linha inteira ainda conta.
  const tabFromMiddle = indentEdit('um\ndois', 1, 5, false);
  assert(
    tabFromMiddle.from === 0 && tabFromMiddle.text === '  um\n  dois',
    'Indentação de bloco parte do início da linha, não do cursor'
  );

  const shiftTab = indentEdit('  um\n  dois', 0, 11, true);
  assert(shiftTab.text === 'um\ndois', 'Shift+Tab remove a indentação das linhas');

  const shiftTabTab = indentEdit('\tum', 0, 0, true);
  assert(shiftTabTab.text === 'um', 'Shift+Tab também remove indentação feita com tab');

  const shiftTabNoIndent = indentEdit('um', 0, 0, true);
  assert(shiftTabNoIndent.text === 'um', 'Shift+Tab em linha sem indentação não corta o texto');

  const roundTripIndent = indentEdit('a\nb', 0, 3, false);
  const backAgain = indentEdit(roundTripIndent.text, 0, roundTripIndent.text.length, true);
  assert(backAgain.text === 'a\nb', 'Indentar e desindentar devolve o texto original');

  // Multi-servidor (#400): proxy da instância ativa e bus silencioso
  console.log('\n--- Multi-servidor: instância ativa e bus silencioso (#400) ---');

  const alvoA = { valor: 1, dobro() { return this.valor * 2; } };
  const alvoB = { valor: 10, dobro() { return this.valor * 2; } };
  let atual = alvoA;
  const proxy = createActiveProxy<typeof alvoA>(() => atual);

  assert(proxy.valor === 1, 'Proxy lê a propriedade da instância ativa');
  assert(proxy.dobro() === 2, 'Método do proxy roda com o "this" da instância real');
  atual = alvoB;
  assert(proxy.valor === 10 && proxy.dobro() === 20, 'Trocar a instância ativa muda o que o proxy enxerga');
  proxy.valor = 11;
  assert(alvoB.valor === 11 && alvoA.valor === 1, 'Escrita pelo proxy atinge só a instância ativa');
  assert('dobro' in proxy, 'Operador "in" enxerga os membros da instância ativa');

  const chatVisivel = createChatStore();
  const chatFundo = createChatStore();
  chatFundo.bus = silentBus;
  setActiveChatStore(chatVisivel);

  let avisos = 0;
  const desligar = appEvents.on('chat.message_added', () => { avisos++; });

  const mensagem = (id: string) => ({
    id,
    channelId: 'c1',
    userId: 'u1',
    userNickname: 'alguem',
    content: 'oi',
    createdAt: Date.now(),
  });

  chatFundo.addMessage(mensagem('m1'));
  assert(avisos === 0, 'Mensagem em servidor de fundo não notifica a interface');
  assert(chatFundo.getMessages('c1').length === 1, 'Mensagem de fundo é guardada na store daquele servidor');
  assert(chatVisivel.getMessages('c1').length === 0, 'Servidor visível não recebe a mensagem do outro servidor');

  chatVisivel.addMessage(mensagem('m2'));
  assert(avisos === 1, 'Mensagem do servidor visível notifica a interface');

  assert(chatStore.getMessages('c1').length === 1, 'Singleton exportado resolve para a store ativa');
  setActiveChatStore(chatFundo);
  assert(chatStore.getMessages('c1')[0].id === 'm1', 'Ativar outra sessão troca o conteúdo visto pelo singleton');
  setActiveChatStore(chatVisivel);

  chatFundo.markUnread('c1');
  assert(chatFundo.hasAnyUnread(), 'Servidor de fundo com mensagem nova reporta não lidas para o badge da rail');
  assert(!chatVisivel.hasAnyUnread(), 'Servidor visível sem mensagem nova não pede badge');
  desligar();

  // Dados dos servidores criados (#364)
  console.log('--- Testando pasta de dados por servidor ---');
  assert(isSafeServerId('created-1756400000000-a1b2c3'), 'Id gerado pelo app é aceito');
  assert(!isSafeServerId('..'), 'Id ".." é rejeitado');
  assert(!isSafeServerId('../../etc'), 'Id com travessia de caminho é rejeitado');
  assert(!isSafeServerId('pasta/servidor'), 'Id com barra é rejeitado');
  assert(!isSafeServerId(''), 'Id vazio é rejeitado');
  assert(
    serverDataDirFor('/base', 'created-1') === path.join('/base', 'created-1'),
    'Cada servidor recebe uma pasta própria dentro de server-data'
  );

  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'monky-server-data-'));
  fs.writeFileSync(path.join(baseDir, 'server.db'), 'db-antigo');
  fs.mkdirSync(path.join(baseDir, 'avatars'));
  fs.writeFileSync(path.join(baseDir, 'avatars', 'a.png'), 'x');

  const firstDir = path.join(baseDir, 'created-1');
  assert(migrateLegacyServerData(baseDir, firstDir), 'Layout antigo é adotado pelo primeiro servidor que inicia');
  assert(
    fs.readFileSync(path.join(firstDir, 'server.db'), 'utf-8') === 'db-antigo',
    'O banco antigo é preservado, não descartado'
  );
  assert(fs.existsSync(path.join(firstDir, 'avatars', 'a.png')), 'Avatares acompanham o banco na migração');
  assert(!fs.existsSync(path.join(baseDir, 'server.db')), 'O banco solto some da raiz de server-data');

  const secondDir = path.join(baseDir, 'created-2');
  assert(
    !migrateLegacyServerData(baseDir, secondDir),
    'Um segundo servidor não herda nada: é essa herança que trazia o nome antigo de volta (#364)'
  );
  assert(!fs.existsSync(path.join(secondDir, 'server.db')), 'O segundo servidor nasce com a pasta vazia');

  fs.rmSync(baseDir, { recursive: true, force: true });

  // Renomear servidor reflete na Home e na barra lateral (#85)
  console.log('\n--- Testando rename do servidor salvo (#85) ---');
  const { ConnectionStore } = require('../src/renderer/stores/connectionStore');
  const conexao = new ConnectionStore();
  conexao.savedServers = [
    { host: '127.0.0.1', port: 3000, name: 'Nome Antigo', lastConnected: 1, iconUrl: 'antigo.png' },
    { host: '10.0.0.9', port: 3000, name: 'Outro Servidor', lastConnected: 2 },
  ];
  conexao.createdServers = [
    { id: 'created-1', name: 'Nome Antigo', port: 3000, voiceChannel: 'Geral', textChannel: 'geral', createdAt: 1, lastStarted: 1 },
  ];

  conexao.updateSavedServerMeta('127.0.0.1', 3000, { name: 'Nome Novo', iconUrl: 'novo.png' });
  assert(conexao.savedServers[0].name === 'Nome Novo', 'O rename chega ao servidor salvo, que é de onde a Home e a barra lateral leem');
  assert(conexao.savedServers[0].iconUrl === 'novo.png', 'O ícone continua sendo atualizado junto');
  assert(conexao.savedServers[1].name === 'Outro Servidor', 'Os outros servidores salvos não são tocados');

  conexao.updateSavedServerIcon('127.0.0.1', 3000, null);
  assert(conexao.savedServers[0].iconUrl === undefined, 'Remover o ícone continua funcionando pelo método antigo');
  assert(conexao.savedServers[0].name === 'Nome Novo', 'Atualizar só o ícone não apaga o nome');

  conexao.renameCreatedServerByPort(3000, 'Nome Novo');
  assert(conexao.createdServers[0].name === 'Nome Novo', 'Meus Servidores acompanha o rename do servidor hospedado aqui');
  conexao.renameCreatedServerByPort(3000, '');
  assert(conexao.createdServers[0].name === 'Nome Novo', 'Nome vazio não apaga o que já estava lá');
  conexao.updateSavedServerMeta('192.168.0.1', 3000, { name: 'Inexistente' });
  assert(conexao.savedServers.length === 2, 'Servidor que não está na lista não cria entrada nova');

  // Extensão do avatar ao salvar a foto ampliada (#406)
  console.log('\n--- Testando extensão do avatar (#406) ---');
  assert(avatarFileExtension('/avatars/abc.png') === 'png', 'PNG é reconhecido');
  assert(avatarFileExtension('/avatars/abc.jpeg') === 'jpeg', 'JPEG não vira png no download');
  assert(avatarFileExtension('/avatars/abc.webp?v=2') === 'webp', 'Query string não engole a extensão');
  assert(avatarFileExtension('/avatars/sem-extensao') === 'png', 'Sem extensão cai no padrão');
  assert(avatarFileExtension(null) === 'png', 'Avatar ausente cai no padrão sem quebrar');

  // Sincronização de Presets de Qualidade de Vídeo e Compartilhamento de Tela (#474)
  console.log('\n--- Testando sincronização de presets de qualidade de tela (#474) ---');
  const { videoService } = require('../src/renderer/core/VideoService');
  const { settingsStore: globalSettingsStore } = require('../src/renderer/stores/settingsStore');

  // Testar Extremo (4K 120), o topo dos perfis
  globalSettingsStore.qualityPreset = 'UHD120';
  videoService.applyQualityPreset('UHD120');
  const uhdProfile = videoService.getProfile();
  assert(uhdProfile.screenWidth === 3840, 'UHD120 preset define resolução de tela 3840 de largura');
  assert(uhdProfile.screenHeight === 2160, 'UHD120 preset define resolução de tela 2160 de altura');
  assert(uhdProfile.screenFps === 120, 'UHD120 preset define 120 fps para tela');
  assert(uhdProfile.screenBitrateKbps === 40000, 'UHD120 preset define 40000 kbps para tela');

  // Testar GAMING (Fluido) preset
  globalSettingsStore.qualityPreset = 'GAMING';
  videoService.applyQualityPreset('GAMING');
  const gamingProfile = videoService.getProfile();
  assert(gamingProfile.screenWidth === 1920 && gamingProfile.screenHeight === 1080, 'GAMING preset é 1080p');
  assert(gamingProfile.screenFps === 60, 'GAMING preset é 60 fps');
  assert(gamingProfile.screenBitrateKbps === 8000, 'GAMING preset define 8000 kbps');

  // Testar ECONOMIC preset
  globalSettingsStore.qualityPreset = 'ECONOMIC';
  videoService.applyQualityPreset('ECONOMIC');
  const economicProfile = videoService.getProfile();
  assert(economicProfile.screenWidth === 640 && economicProfile.screenHeight === 360, 'ECONOMIC preset é 360p');
  assert(economicProfile.screenFps === 30, 'ECONOMIC preset não fica abaixo de 30 fps');
  assert(economicProfile.screenBitrateKbps === 700, 'ECONOMIC preset capa bitrate em 700 kbps');

  // Testar CUSTOM preset
  globalSettingsStore.qualityPreset = 'CUSTOM';
  globalSettingsStore.customProfile = {
    name: 'Personalizado',
    audioBitrateKbps: 48,
    cameraWidth: 1920,
    cameraHeight: 1080,
    cameraFps: 60,
    cameraBitrateKbps: 4000,
    screenWidth: 2560,
    screenHeight: 1440,
    screenFps: 60,
    screenBitrateKbps: 48000,
  };
  videoService.applyQualityPreset('CUSTOM');
  const customProfile = videoService.getProfile();
  assert(customProfile.screenWidth === 2560 && customProfile.screenHeight === 1440, 'CUSTOM preset aceita 1440p personalizado');
  assert(customProfile.screenFps === 60, 'CUSTOM preset aceita 60 fps');
  assert(customProfile.screenBitrateKbps === 48000, 'CUSTOM preset aceita 48000 kbps de bitrate');

  // Priorização de codecs da câmera por transporte (#835)
  console.log('\n--- Testando priorização de codecs de vídeo WebRTC ---');
  const { sortVideoCodecs } = require('@monky/client-core');

  const mockCodecs = [
    { mimeType: 'video/H264', clockRate: 90000 },
    { mimeType: 'video/rtx', clockRate: 90000 },
    { mimeType: 'video/VP8', clockRate: 90000 },
    { mimeType: 'video/AV1', clockRate: 90000 },
    { mimeType: 'video/VP9', clockRate: 90000 },
    { mimeType: 'video/ulpfec', clockRate: 90000 },
  ];
  const primaryOrder = (codecs: Array<{ mimeType: string }>) => codecs.map(c => c.mimeType)
    .filter(mime => !/\/(rtx|ulpfec)$/.test(mime)).join(',');

  const sfuOrder = sortVideoCodecs(mockCodecs, 'sfu');
  assert(primaryOrder(sfuOrder) === 'video/AV1,video/VP9,video/VP8,video/H264',
    'No SFU, a câmera prefere AV1 > VP9 > VP8 > H.264');
  const p2pOrder = sortVideoCodecs(mockCodecs, 'p2p');
  assert(primaryOrder(p2pOrder) === 'video/H264,video/AV1,video/VP9,video/VP8',
    'No P2P, a câmera prefere H.264 > AV1 > VP9 > VP8');
  for (const sorted of [sfuOrder, p2pOrder]) {
    const mimeOrder = sorted.map((c: any) => c.mimeType);
    assert(mimeOrder.includes('video/rtx') && mimeOrder.includes('video/ulpfec'), 'Codecs auxiliares são preservados na lista');
    assert(sorted.length === mockCodecs.length, 'Nenhum codec é perdido na ordenação');
  }

  // Testar subconjunto sem AV1
  const subset = sortVideoCodecs([
    { mimeType: 'video/H264' },
    { mimeType: 'video/VP8' },
  ], 'sfu');
  assert(subset[0].mimeType === 'video/VP8', 'No SFU, VP8 supera H264 quando AV1 e VP9 não estão presentes');
  assert(subset[1].mimeType === 'video/H264', 'H264 fica como fallback no SFU');

  // No P2P, o H.264 que o hardware do Windows atende (42001f, packetization-mode=1) vem na frente
  const h264Profiles = [
    { mimeType: 'video/AV1', sdpFmtpLine: 'level-idx=5;profile=0;tier=0' },
    { mimeType: 'video/H264', sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=0;profile-level-id=42001f' },
    { mimeType: 'video/H264', sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f' },
    { mimeType: 'video/H264', sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f' },
    { mimeType: 'video/H264', sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=4d001f' },
  ];
  const p2pProfiles = sortVideoCodecs(h264Profiles, 'p2p').map((c: any) => c.sdpFmtpLine);
  assert(p2pProfiles[0] === 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f',
    'No P2P, o H.264 Baseline 42001f com packetization-mode=1 é o primeiro');
  assert(p2pProfiles.slice(1, 3).every((fmtp: string) => fmtp.includes('packetization-mode=1')),
    'Os demais perfis H.264 com packetization-mode=1 mantêm a ordem do runtime antes do single NAL');
  assert(p2pProfiles[3].includes('packetization-mode=0') && p2pProfiles[4].startsWith('level-idx'),
    'O H.264 single NAL vem por último entre os H.264, antes do AV1');

  // R-VOICE-10: a escolha de codec da câmera salva antes do #717 não decide mais nada;
  // nem o preset de qualidade (#835): a ordem depende só do transporte
  storageMap.set('monky_settings', JSON.stringify({ preferredVideoCodec: 'vp9', qualityPreset: 'NORMAL' }));
  const legacyCodecStore = new SettingsStore();
  legacyCodecStore.save();
  assert(!('preferredVideoCodec' in JSON.parse(storageMap.get('monky_settings')!)),
    'A preferência de codec da câmera sem UI some das configurações salvas');
  const { getPrioritizedVideoCodecs } = require('@monky/client-core');
  const fakeCapabilities = { codecs: mockCodecs.map(codec => ({ ...codec })) };
  const runtime = ['RTCRtpSender', 'RTCRtpReceiver'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name] of runtime) {
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: { getCapabilities: () => fakeCapabilities } });
  }
  try {
    for (const preset of ['NORMAL', 'GAMING'] as const) {
      globalSettingsStore.qualityPreset = preset;
      assert(getPrioritizedVideoCodecs()[0].mimeType === 'video/H264',
        `No P2P, a câmera começa em H.264 no preset ${preset}, sem herdar a preferência VP9 salva antes do #717`);
    }
  } finally {
    globalSettingsStore.qualityPreset = 'NORMAL';
    for (const [name, descriptor] of runtime) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }

  // Testar ServerStore com VoiceMode
  console.log('\n--- Testando ServerStore com voiceMode ---');
  const { createServerStore } = require('../src/renderer/stores/serverStore');
  const sStore = createServerStore();
  sStore.setServerDetails({
    id: 'test-srv-sfu',
    name: 'Servidor SFU',
    createdAt: Date.now(),
    channels: [],
    members: [],
    voiceMode: 'sfu',
  }, { id: 'u1', nickname: 'TestUser', status: 'ONLINE' });
  assert(sStore.serverDetails?.voiceMode === 'sfu', 'ServerStore armazena voiceMode: "sfu"');
  sStore.applySettings({ name: 'Servidor P2P', hasPassword: false, allowSoundboard: true, allowEveryoneMention: true, allowMessageEdit: true, voiceMode: 'p2p' });
  assert(sStore.serverDetails?.voiceMode === 'p2p', 'applySettings atualiza voiceMode para "p2p"');
  assert(sStore.serverDetails?.name === 'Servidor P2P' && sStore.serverDetails.allowMessageEdit === true,
    'applySettings aplica nome e interruptores enviados');
  sStore.applySettings({ name: 'Servidor P2P', hasPassword: true });
  assert(sStore.serverDetails?.voiceMode === 'p2p' && sStore.serverDetails.allowMessageEdit === true && sStore.serverDetails.hasPassword,
    'applySettings preserva o que o servidor não enviou');

  // Testar SfuClientEngine
  console.log('\n--- Testando SfuClientEngine ---');
  const { SfuClientEngine } = require('@monky/client-core');
  const { rendererVoiceEnv } = require('../src/renderer/core/webrtc/voiceEnv');
  const mockSignalClient = {
    sendRequest: async (type: string, payload: any) => ({ success: true }),
    send: (type: string, payload: any) => {},
    on: () => () => {},
  };
  let connectionFailedCalled = false;
  const sfuEngine = new SfuClientEngine(mockSignalClient as any, {
    onConsumerTrack: () => {},
    onConsumerClosed: () => {},
    onConnectionFailed: () => { connectionFailedCalled = true; },
    onConnected: () => {},
  }, rendererVoiceEnv);
  assert(typeof sfuEngine.join === 'function', 'SfuClientEngine possui método join');
  assert(typeof sfuEngine.produceMic === 'function', 'SfuClientEngine possui método produceMic');
  assert(typeof sfuEngine.produceCamera === 'function', 'SfuClientEngine possui método produceCamera');
  assert(sfuEngine.isReady() === false, 'SfuClientEngine nasce com isReady() === false antes do join');
  sfuEngine.leave();
  assert(sfuEngine.isReady() === false, 'SfuClientEngine.leave() limpa o estado com segurança');

  // Alvos da pré-visualização de link (#372)
  console.log('\n--- Endereços recusados pela pré-visualização de link ---');
  for (const interno of ['127.0.0.1', '10.0.0.5', '192.168.1.1', '172.16.4.2', '169.254.169.254', '100.64.0.1', '0.0.0.0']) {
    assert(!isPublicAddress(interno), `${interno} é tratado como interno`);
  }
  for (const publico of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '192.169.0.1', '99.99.99.99']) {
    assert(isPublicAddress(publico), `${publico} continua alcançável`);
  }
  assert(!isPublicAddress('::1'), 'Loopback IPv6 é interno');
  assert(!isPublicAddress('fd00::1'), 'Unique local IPv6 é interno');
  assert(!isPublicAddress('fe80::1'), 'Link-local IPv6 é interno');
  assert(!isPublicAddress('::ffff:192.168.0.1'), 'IPv4 mapeado em IPv6 não escapa da checagem');
  assert(isPublicAddress('2606:4700:4700::1111'), 'IPv6 público continua alcançável');
  assert(isLocalHostname('localhost') && isLocalHostname('impressora.local'), 'Nomes locais são recusados');
  assert(!isLocalHostname('exemplo.com'), 'Domínio comum não é recusado pelo nome');

  console.log(`\n=== Relatório dos Testes ===`);
  console.log(`Total: ${passed + failed} | Passaram: ${passed} | Falharam: ${failed}`);

  if (failed > 0) {
    process.exit(1);
  }
}

runTests();
