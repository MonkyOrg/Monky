const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { once } = require('node:events');
const { createRequire } = require('node:module');
const { generateKeyPairSync, randomUUID } = require('node:crypto');

const repo = path.resolve(__dirname, '..', '..');
const config = JSON.parse(process.env.MONKY_QA_SERVICE);
assert.ok(process.send && path.isAbsolute(config.root) && ['server', 'bot'].includes(config.role));
assert.equal(fs.realpathSync(process.cwd()), fs.realpathSync(path.join(config.root, config.role)));
const shared = require(path.join(repo, 'packages', 'shared', 'dist', 'index.js'));
let service, stopping, starting;

/** A gradient picture of `width` by `height` in `color`, as a real PNG the chat previews. */
function qaPng(width, height, [red, green, blue]) {
  const zlib = require('node:zlib');
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = y * (width * 3 + 1) + 1 + x * 3;
      const shade = 0.45 + 0.55 * (x + y) / (width + height);
      raw[offset] = red * shade;
      raw[offset + 1] = green * shade;
      raw[offset + 2] = blue * shade;
    }
  }
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** A one-page PDF saying 	ext, so opening the downloaded file works. */
function qaPdf(text) {
  const stream = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => { const at = body.length; body += `${index + 1} 0 obj\n${object}\nendobj\n`; return at; });
  const table = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(at => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

/** A WAV of `bytes` with a soft note once a second, so the audio player has something to play. */
function qaWav(bytes) {
  const rate = 22_050;
  const samples = bytes - 44;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + samples, 4);
  header.write('WAVEfmt ', 8, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(samples, 40);
  const second = Buffer.alloc(rate);
  for (let at = 0; at < rate; at++) second[at] = Math.round(128 + 40 * Math.exp((-6 * at) / rate) * Math.sin((2 * Math.PI * 440 * at) / rate));
  return Buffer.concat([header, Buffer.alloc(samples, second)]);
}

async function freePort() {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
  return port;
}

async function startServer() {
  const { MonkyServer } = require(path.join(repo, 'apps', 'server', 'dist', 'server.js'));
  const {
    SqliteAttachmentRepository,
    SqliteRoleRepository,
    SqliteServerRepository,
    SqliteUserRepository,
  } = require(path.join(repo, 'apps', 'server', 'dist', 'infrastructure', 'database', 'SqliteRepositories.js'));
  const port = await freePort();
  // An invitation carries this computer's real addresses, so the server has to answer at them.
  const listenHost = config.invite ? '0.0.0.0' : '127.0.0.1';
  const server = await MonkyServer.create({
    port, dataDir: process.cwd(), password: config.password, serverName: `Monky QA ${config.scenario}`,
    maxUsers: config.scenario === 'connected' ? 150 : undefined,
    voiceMode: config.sfu ? 'sfu' : 'p2p', initialTextChannel: 'qa-chat', initialVoiceChannel: 'QA Voice',
  });
  try {
    // Same instance-scoped network seam as the existing real-server E2E actor:
    // no auth/database methods are replaced and no normal server defaults change.
    // The port is owned by the TLS/plain listener in front of the HTTP server (#860).
    assert.ok(server.httpServer instanceof http.Server);
    const socketServer = server.listener.listener;
    const listen = socketServer.listen;
    socketServer.listen = function(requestedPort, host, ...args) {
      assert.equal(requestedPort, port);
      assert.equal(host, '0.0.0.0');
      return Reflect.apply(listen, this, [port, listenHost, ...args]);
    };
    server.lanBroadcaster.start = async () => {};
    await server.start();
    assert.equal(server.listener.address().address, listenHost);
    if (config.scenario === 'connected' && !config.smoke) {
      await new SqliteServerRepository(server.dbConn.getDb()).updateServer({
        recentSoundCacheEnabled: true,
        recentSoundCacheLimit: 5,
      });
      await server.wsServer.recentSoundCache.configure(true, 5);
      const listForum = server.wsServer.forumService.list.bind(server.wsServer.forumService);
      server.wsServer.forumService.list = async (...args) => {
        await new Promise(resolve => setTimeout(resolve, 650));
        return listForum(...args);
      };
    }
    const seedMembers = async names => {
      assert.ok(Array.isArray(names) && names.length <= 10 &&
        names.every(name => typeof name === 'string' && name.length > 0 && name.length <= 32));
      const db = server.dbConn.getDb();
      const users = new SqliteUserRepository(db);
      const roles = new SqliteRoleRepository(db);
      const defaultRoles = await roles.getDefaultRoles();
      const now = Date.now();
      for (const nickname of names) {
        const existing = await users.findByNickname(nickname);
        if (existing) continue;
        const id = randomUUID();
        await users.create({
          id,
          clientId: randomUUID(),
          publicKey: generateKeyPairSync('ed25519').publicKey
            .export({ type: 'spki', format: 'der' }).toString('hex'),
          nickname,
          avatarPath: null,
          createdAt: now,
          lastSeenAt: now,
        });
        for (const role of defaultRoles) await roles.assignRole(id, role.id);
      }
      return { members: (await users.listAll()).length };
    };
    // Custom roles held by seeded members, so role submenus and role names have something to show.
    const seedRoles = async () => {
      assert.equal(config.scenario, 'connected');
      const db = server.dbConn.getDb();
      const users = new SqliteUserRepository(db);
      const roles = new SqliteRoleRepository(db);
      const position = (await roles.listAll()).length;
      const fixtures = [
        { name: 'QA Moderador', color: '#507DBC', holder: 'QA Ana' },
        { name: 'QA Convidado', color: '#5A9367', holder: 'QA Bruno' },
      ];
      for (const [index, fixture] of fixtures.entries()) {
        if (await roles.findByName(fixture.name)) continue;
        const id = randomUUID();
        await roles.create({
          id, name: fixture.name, color: fixture.color, permissions: 0,
          position: position + index, isDefault: false, createdAt: Date.now(),
        });
        const holder = await users.findByNickname(fixture.holder);
        assert.ok(holder, `Seed ${fixture.holder} before its role.`);
        await roles.assignRole(holder.id, id);
      }
      return { roles: (await roles.listAll()).filter(role => !role.isDefault).length };
    };
    const seedEmptyForum = async () => {
      assert.equal(config.scenario, 'empty-forum');
      const names = Array.from({ length: 19 }, (_, index) => `QA Usuario ${String(index + 1).padStart(2, '0')}`);
      await seedMembers(names.slice(0, 10));
      const seeded = await seedMembers(names.slice(10));
      const roles = new SqliteRoleRepository(server.dbConn.getDb());
      const existing = await roles.listAll();
      assert.ok(existing.length <= 10);
      for (let index = existing.length; index < 10; index++) {
        await roles.create({
          id: randomUUID(), name: `QA Cargo ${String(index - existing.length + 1).padStart(2, '0')}`,
          color: ['#507DBC', '#5A9367', '#B07BAC', '#D69842'][index % 4],
          permissions: 0, position: index, isDefault: false, createdAt: Date.now(),
        });
      }
      await new SqliteServerRepository(server.dbConn.getDb()).updateServer({ eventsEnabled: true });
      const created = await server.wsServer.channelService.createChannel({
        name: 'forum-vazio', type: 'FORUM', isPrivate: false, allowedRoleIds: [], botCommandsEnabled: true,
      });
      assert.equal(created.channel.type, 'FORUM');
      return { id: created.channel.id, members: seeded.members, roles: (await roles.listAll()).length, threads: 0 };
    };
    const qaResponseNames = [
      'QA Ana',
      'QA Bruno',
      'QA Carla',
      ...Array.from({ length: 97 }, (_, index) => `QA Respondente ${String(index + 1).padStart(3, '0')}`),
    ];
    const seedChatHistory = async () => {
      assert.equal(config.scenario, 'connected');
      await seedMembers(qaResponseNames.slice(0, 10));
      const users = new SqliteUserRepository(server.dbConn.getDb());
      const byName = new Map((await users.listAll()).map(user => [user.nickname, user]));
      const authors = qaResponseNames.slice(0, 10).map(name => byName.get(name));
      assert.ok(authors.every(Boolean), 'The QA chat authors are missing.');
      const channel = (await server.wsServer.channelService.listChannels()).find(entry => entry.name === 'qa-chat');
      assert.ok(channel, 'The QA text channel is missing.');
      for (let index = 0; index < 60; index++) {
        const number = String(index + 1).padStart(2, '0');
        const sent = await server.wsServer.chatService.sendMessage(authors[index % authors.length].id, channel.id,
          `Mensagem de exemplo ${number} / Sample message ${number}\nHistórico para testar rolagem e o aviso de digitação. / History for testing scrolling and the typing indicator.`);
        assert.ok(sent.success, sent.errorMessage);
      }
      return { messages: 60 };
    };
    const seedLiveForm = async value => {
      assert.ok(value && typeof value.userId === 'string' && typeof value.channelId === 'string');
      const community = server.wsServer.communityService;
      assert.ok(community && server.wsServer.community);
      await community.updateSettings(value.userId, { eventsEnabled: true });
      const created = await community.createNativeForm(value.userId, {
        channelId: value.channelId,
        durationMinutes: 1440,
        audience: shared.PUBLIC_AUDIENCE,
        form: {
          title: 'Formulário QA — todos os tipos',
          description: 'Exemplo ativo para validar todos os tipos de pergunta.',
          submitLabel: 'Enviar respostas',
          fields: [
            {
              name: 'short_text', label: 'Texto curto', type: 'text', required: true,
              placeholder: 'Digite uma resposta curta', maxLength: 100,
            },
            {
              name: 'long_text', label: 'Texto longo', type: 'text', multiline: true,
              placeholder: 'Digite uma resposta detalhada', maxLength: 1000,
            },
            {
              name: 'number', label: 'Número', type: 'integer',
              placeholder: 'Digite um número', min: 0, max: 100,
            },
            { name: 'yes_no', label: 'Sim ou não', type: 'boolean', required: true },
            {
              name: 'single_choice', label: 'Escolha única', type: 'select', presentation: 'buttons',
              required: true,
              choices: [
                { value: 'single_a', label: 'Opção única A' },
                { value: 'single_b', label: 'Opção única B' },
                { value: 'single_c', label: 'Opção única C' },
              ],
            },
            {
              name: 'multiple_choice', label: 'Escolha múltipla', type: 'multi-select', required: true,
              choices: [
                { value: 'multiple_a', label: 'Opção múltipla A' },
                { value: 'multiple_b', label: 'Opção múltipla B' },
                { value: 'multiple_c', label: 'Opção múltipla C' },
              ],
            },
            {
              name: 'dropdown', label: 'Dropdown', type: 'select', presentation: 'dropdown', required: true,
              placeholder: 'Escolher',
              choices: [
                { value: 'dropdown_a', label: 'Opção dropdown A' },
                { value: 'dropdown_b', label: 'Opção dropdown B' },
                { value: 'dropdown_c', label: 'Opção dropdown C' },
              ],
            },
            { name: 'rating', label: 'Classificação', type: 'rating', required: true },
          ],
        },
      });
      const anonymous = await community.createNativeForm(value.userId, {
        channelId: value.channelId,
        durationMinutes: 1440,
        audience: shared.PUBLIC_AUDIENCE,
        form: {
          ...created.form,
          title: 'Formulário QA anônimo — 100 respostas',
          description: 'Exemplo anônimo: resultados e CSV não revelam identidade nem horário.',
          anonymous: true,
        },
      });
      const responseNames = qaResponseNames;
      for (let index = 3; index < responseNames.length; index += 10) {
        await seedMembers(responseNames.slice(index, index + 10));
      }
      const responseNameSet = new Set(responseNames);
      const users = new SqliteUserRepository(server.dbConn.getDb());
      const qaMembers = (await users.listAll()).filter(user => responseNameSet.has(user.nickname));
      assert.equal(qaMembers.length, 100);
      const choice = index => ['a', 'b', 'c'][index % 3];
      for (const [index, member] of qaMembers.entries()) {
        const selected = choice(index);
        const multiple = [`multiple_${selected}`];
        if (index % 2 === 0) multiple.push(`multiple_${choice(index + 1)}`);
        const values = {
          short_text: index >= 1 && index <= 3
            ? 'Resposta curta repetida'
            : `Resposta ${String(index + 1).padStart(3, '0')}`,
          long_text: index >= 4 && index <= 7
            ? 'Este texto longo aparece em quatro respostas.'
            : `Detalhes de teste ${String(index + 1).padStart(3, '0')}.`,
          number: [10, 25, 50, 75][index % 4],
          yes_no: index % 3 !== 0,
          single_choice: `single_${selected}`,
          multiple_choice: multiple,
          dropdown: `dropdown_${choice(index + 1)}`,
          rating: (index % 5) + 1,
        };
        await community.submitNativeForm(member.id, {
          id: created.id, expectedRevision: created.revision, values,
        });
        await community.submitNativeForm(member.id, {
          id: anonymous.id, expectedRevision: anonymous.revision, values,
        });
      }
      await server.wsServer.community.refresh();
      return {
        id: created.id,
        anonymousId: anonymous.id,
        forms: 2,
        fields: created.form.fields.length,
        responses: qaMembers.length,
      };
    };
    const paceDownloads = bytesPerSecond => {
      const listeners = server.httpServer.listeners('request');
      server.httpServer.removeAllListeners('request');
      server.httpServer.on('request', (req, res) => {
        if (req.method === 'GET' && req.url?.startsWith('/attachments/')) {
          const { write, emit } = res;
          const started = performance.now();
          let sent = 0, socketFull = false, held = false;
          res.write = function(chunk, ...rest) {
            socketFull = !write.call(this, chunk, ...rest);
            sent += chunk.length;
            const wait = sent * 1000 / bytesPerSecond - (performance.now() - started);
            if (wait <= 0) return !socketFull;
            held = true;
            setTimeout(() => {
              held = false;
              if (!socketFull) emit.call(this, 'drain');
            }, wait);
            return false;
          };
          // The socket's own drain would resume the file before its time.
          res.emit = function(event, ...args) {
            if (event === 'drain') {
              socketFull = false;
              if (held) return true;
            }
            return emit.call(this, event, ...args);
          };
        }
        for (const listener of listeners) listener.call(server.httpServer, req, res);
      });
    };
    // A server picture and banner, so viewing, changing and removing them can be tested right away.
    const seedPictures = async () => {
      assert.equal(config.scenario, 'connected');
      const { authService, communityService } = server.wsServer;
      const icon = await authService.updateServerSettings({ iconBase64: qaPng(256, 256, [88, 101, 242]).toString('base64') });
      assert.ok(icon.success, icon.errorMessage);
      const { eventsEnabled, disabledAt } = communityService.repository.settings();
      const banner = await communityService.saveImage(qaPng(1000, 400, [181, 93, 214]).toString('base64'));
      communityService.repository.setSettings(eventsEnabled, banner, disabledAt);
      return { icon: icon.settings?.iconUrl, banner: communityService.settings().bannerUrl };
    };
    // Chat files of every kind, one of them large enough to watch a download progress, with the storage
    // filled past the share where the list marks what the automatic cleanup takes first (server-files).
    const seedFiles = async () => {
      assert.equal(config.scenario, 'connected');
      const db = server.dbConn.getDb();
      const users = new SqliteUserRepository(db);
      const attachments = new SqliteAttachmentRepository(db);
      const [ana, bruno, carla] = await Promise.all(['QA Ana', 'QA Bruno', 'QA Carla'].map(name => users.findByNickname(name)));
      assert.ok(ana && bruno && carla, 'Seed the QA members before their files.');
      const channel = (await server.wsServer.channelService.listChannels()).find(entry => entry.name === 'qa-chat');
      assert.ok(channel, 'The QA text channel is missing.');
      const megabyte = 1024 * 1024;
      const scale = config.smoke ? 1 / 50 : 1;
      const sized = bytes => ({ bytes: Math.max(1024, Math.round(bytes * scale)) });
      const recording = qaWav(sized(10 * megabyte).bytes);
      const messages = [
        { sender: ana, caption: 'Gravações da call de ontem (1/2)', files: [1, 2, 3, 4].map(number =>
          ({ name: `gravacao-da-call-0${number}.wav`, kind: 'file', data: recording })) },
        { sender: bruno, caption: 'Gravações da call de ontem (2/2)', files: [5, 6, 7, 8].map(number =>
          ({ name: `gravacao-da-call-0${number}.wav`, kind: 'file', data: recording })) },
        { sender: carla, caption: 'Prints do jogo', files: [[88, 101, 242], [35, 165, 90], [240, 178, 50], [242, 63, 67], [181, 93, 214]]
          .map((color, index) => ({ name: `print-0${index + 1}.png`, kind: 'image', data: qaPng(480, 270, color) })) },
        { sender: ana, caption: 'Relatório do mês e as fotos', files: [
          { name: 'relatorio-mensal.pdf', kind: 'file', data: qaPdf('Relatorio mensal do servidor de QA') },
          { name: 'fotos-da-viagem.zip', kind: 'file', ...sized(2 * megabyte) },
        ] },
        { sender: bruno, caption: 'Instalador que pediram', files: [{ name: 'instalador-do-jogo.exe', kind: 'file', ...sized(megabyte) }] },
        { sender: carla, caption: 'Backup completo do servidor', files: [{ name: 'backup-do-servidor.zip', kind: 'file', ...sized(400 * megabyte) }] },
      ];
      const all = messages.flatMap(message => message.files);
      const used = all.reduce((sum, file) => sum + (file.data?.length ?? file.bytes), 0);
      const biggest = Math.max(...all.map(file => file.data?.length ?? file.bytes));
      // 93% used: past the 75% that marks the next files to go, and a 40 MB upload makes room by removing them.
      const maxTotal = Math.ceil(used / 0.93 / megabyte) * megabyte;
      await new SqliteServerRepository(db).updateServer({
        maxAttachmentStorageBytes: maxTotal, maxAttachmentFileBytes: Math.ceil((biggest + 50 * megabyte) / megabyte) * megabyte,
      });
      const directory = path.join(process.cwd(), 'attachments');
      let createdAt = Date.now() - all.length * 60_000;
      for (const message of messages) {
        const ids = [];
        for (const file of message.files) {
          const id = randomUUID();
          const filename = `${randomUUID()}.${path.extname(file.name).slice(1)}`;
          const target = path.join(directory, filename);
          if (file.data) fs.writeFileSync(target, file.data);
          else {
            const handle = fs.openSync(target, 'w');
            try { fs.ftruncateSync(handle, file.bytes); } finally { fs.closeSync(handle); }
          }
          await attachments.create({
            id, messageId: null, channelId: channel.id, userId: message.sender.id, kind: file.kind, filename,
            originalName: file.name, mimeType: file.kind === 'image' ? 'image/png' : file.name.endsWith('.pdf') ? 'application/pdf'
              : file.name.endsWith('.wav') ? 'audio/wav' : 'application/octet-stream',
            sizeBytes: file.data?.length ?? file.bytes, width: null, height: null, durationMs: null, evicted: false, createdAt,
          });
          createdAt += 60_000;
          ids.push(id);
        }
        const sent = await server.wsServer.chatService.sendMessage(message.sender.id, channel.id, message.caption, ids);
        assert.ok(sent.success, sent.errorMessage);
      }
      // Over loopback the 400 MB arrive in about a second; at a link's pace the download's progress can be followed.
      if (!config.smoke) paceDownloads(20 * megabyte);
      return { files: all.length, usedBytes: used, maxTotalBytes: maxTotal };
    };
    const seedForum = async value => {
      assert.ok(value && Number.isInteger(value.count) && value.count >= 1 && value.count <= 500);
      for (let index = 3; index < qaResponseNames.length; index += 10) {
        await seedMembers(qaResponseNames.slice(index, index + 10));
      }
      const users = new SqliteUserRepository(server.dbConn.getDb());
      const authors = (await Promise.all(qaResponseNames.map(name => users.findByNickname(name))))
        .filter(Boolean);
      assert.equal(authors.length, 100);
      const created = await server.wsServer.channelService.createChannel({
        name: 'forum-de-exemplo', type: 'FORUM', isPrivate: false, allowedRoleIds: [], botCommandsEnabled: true,
      });
      assert.equal(created.channel.type, 'FORUM');
      for (let index = 0; index < value.count; index++) {
        const number = String(index + 1).padStart(3, '0');
        await server.wsServer.forumService.create(authors[index % authors.length].id, {
          id: randomUUID(),
          channelId: created.channel.id,
          title: `Thread de exemplo ${number}`,
          content: `Conteúdo de QA da thread ${number}. Use esta lista para validar lazy loading, skeletons e ordenação.`,
          attachmentIds: [],
        }, () => true);
      }
      return { id: created.channel.id, threads: value.count };
    };
    return {
      ready: { port, name: `Monky QA ${config.scenario}`, protocol: shared.PROTOCOL_VERSION },
      snapshot: async () => ({
        ...await server.getStats(),
        customStatuses: [...server.wsServer.getOnlineUsersMap().values()]
          .filter(({ user }) => user.customStatus)
          .map(({ user }) => ({ userId: user.id, ...user.customStatus })),
      }),
      seedMembers,
      seedRoles,
      seedEmptyForum,
      seedForum,
      seedFiles,
      seedPictures,
      seedChatHistory,
      seedLiveForm,
      close: () => server.stop(),
    };
  } catch (error) { await server.stop(); throw error; }
}

async function startBot() {
  const production = typeof config.botRoot === 'string';
  const fromBot = production ? createRequire(path.join(config.botRoot, 'package.json')) : require;
  const sdk = production ? fromBot('@monky/bot-sdk') : require(path.join(repo, 'packages', 'bot-sdk', 'dist', 'index.js'));
  assert.equal(sdk.PROTOCOL_VERSION, shared.PROTOCOL_VERSION, 'The production bot SDK must match this checkout protocol.');
  const definition = production ? fromBot(path.join(config.botRoot, 'dist', 'commands', 'index.js')) : undefined;
  if (production) {
    assert.equal(typeof definition.registerAllCommands, 'function', 'The checkout must export the real MonkyBot registerAllCommands.');
    assert.ok(shared.botCapabilitiesSchema.safeParse(definition.requestedCapabilities).success,
      'Production MonkyBot must export its actual requestedCapabilities alongside registerAllCommands; QA never invents a production declaration.');
  }
  const requestedCapabilities = shared.botCapabilitiesSchema.parse(production ? definition.requestedCapabilities :
    ['commands', 'local_execution', ...(config.scenario === 'voice' ? ['publish_voice', 'miniapps', 'device_storage'] :
      config.scenario === 'voice-receive' ? ['receive_voice'] : [])]);
  const key = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('hex');
  const bot = new sdk.BotClient({
    requestedCapabilities,
    publicKey: key, name: production ? 'MonkyBot QA production' : 'SDK QA fixture',
    registrationFile: path.join(process.cwd(), 'registrations.json'),
  });
  let disposeCommands, voice, voiceReader;
  let receivedPackets = 0;
  const connected = new Set();
  const close = async () => {
    try { if (disposeCommands) await disposeCommands(); }
    finally { await bot.close(); await voiceReader; }
  };
  const receive = connection => {
    receivedPackets = 0;
    voiceReader = (async () => {
      for await (const packet of connection.receiveAudio()) {
        assert.equal(packet.channelId, connection.channelId);
        assert.ok(packet.sessionId && packet.userId && packet.opus.length);
        receivedPackets++;
      }
    })().catch(error => { console.error('[QA voice receiver]', error); throw error; });
    void voiceReader.catch(() => {});
  };
  const approvedPermissions = async serverId => {
    const deadline = Date.now() + 20_000;
    while (!stopping && Date.now() < deadline) {
      const id = serverId ?? [...connected][0];
      const permissions = id && connected.has(id) ? bot.getPermissions(id) : undefined;
      if (permissions && !permissions.reviewRequired && permissions.reviewedBy &&
          permissions.granted.length === requestedCapabilities.length &&
          requestedCapabilities.every(capability => permissions.granted.includes(capability))) return permissions;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    throw new Error('The SDK did not observe the real server-approved bot capabilities on an authenticated connection.');
  };
  try {
    if (production) {
      disposeCommands = definition.registerAllCommands(bot);
    } else {
      bot.command({
        name: 'qa-ping', description: 'SDK QA fixture only; not production music.',
        handler: context => context.reply('SDK QA fixture: authenticated command completed.'),
      });
      bot.command({
        name: 'qa-local-consent', description: 'SDK fixture for the real local consent and tool setup dialog.',
        localCapabilities: ['youtube-audio'],
        handler: context => context.reply('SDK consent fixture only; no music provider is simulated.'),
      });
      if (config.scenario === 'voice') {
        const platforms = { all: ['desktop', 'web', 'mobile'], undeclared: undefined, computer: ['desktop', 'web'], phone: ['mobile'] };
        bot.command({
          name: 'qa-miniapp', description: 'Open the SDK fixture miniapp in your voice room.',
          options: [{
            name: 'platforms', label: 'Platforms', type: 'string', description: 'What the miniapp declares.',
            choices: [{ label: 'All', value: 'all' }, { label: 'Not declared', value: 'undeclared' },
              { label: 'Computer and browser', value: 'computer' }, { label: 'Phone only', value: 'phone' }],
          }],
          localizations: { 'pt-BR': {
            description: 'Abrir o miniapp da fixture SDK na sua sala de voz.',
            options: { platforms: {
              label: 'Plataformas', description: 'O que o miniapp declara.', placeholder: 'Todas',
              choices: { all: { label: 'Todas' }, undeclared: { label: 'Não declarar' },
                computer: { label: 'Computador e navegador' }, phone: { label: 'Só celular' } },
            } },
          } },
          voiceRequirement: 'joined',
          handler: async context => {
            const declared = platforms[context.args.platforms ?? 'all'];
            await context.createScreen({
              title: context.locale === 'en' ? 'QA miniapp' : 'Miniapp de QA',
              html: fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8'),
              state: { count: 0 }, ...(declared && { platforms: declared }),
            });
          },
        });
        const counts = new Map();
        bot.on('screenRemoved', event => counts.delete(event.instanceId));
        bot.on('screenAction', event => {
          if (event.action !== 'add') return;
          const count = (counts.get(event.instanceId) ?? 0) + 1;
          // Two presses over the same revision: the server refuses the second one, and only accepted presses count.
          bot.updateScreen(event.serverId, { id: event.screenId, instanceId: event.instanceId }, {
            state: { count }, expectedRevision: event.revision,
          }).then(() => counts.set(event.instanceId, count), error => console.error('[QA miniapp]', error.message));
        });
      }
      if (config.scenario === 'voice-receive') bot.command({
        name: 'qa-listen', description: 'Toggle the SDK fixture microphone reception.',
        localizations: { 'pt-BR': { description: 'Alternar a escuta da fixture SDK.' } },
        voiceRequirement: 'same-bot-channel',
        handler: async context => {
          const current = bot.getVoiceConnection(context.serverId);
          if (current) {
            await current.setDeafened(current.isReceivingAudio);
            voice = current;
          } else {
            const channelId = await context.getVoiceChannel();
            if (!channelId) throw new Error('Join the isolated QA voice room first.');
            voice = await bot.joinVoice(context.serverId, channelId, {
              receiveAudio: true, invocationId: context.invocationId,
            });
            receive(voice);
          }
          context.reply(context.locale === 'en'
            ? `Listening: ${voice.isReceivingAudio ? 'on' : 'off'}. Packets received: ${receivedPackets}. No recording.`
            : `Escuta: ${voice.isReceivingAudio ? 'ligada' : 'desligada'}. Pacotes recebidos: ${receivedPackets}. Sem gravação.`);
        },
      });
    }
    bot.on('connected', info => connected.add(info.serverId));
    bot.on('disconnected', info => connected.delete(info.serverId));
    bot.on('error', error => {
      // Command errors may be the test target. Auth/catalog/voice readiness is checked separately.
      console.error('[QA bot]', error.message);
    });
    const server = await bot.serve({
      name: production ? 'MonkyBot QA production' : 'SDK QA fixture',
      description: production ? 'Explicit production checkout; isolated QA state.' : 'Labeled SDK fixture, not MonkyBot music.',
      port: 0, host: '127.0.0.1', publicHost: '127.0.0.1',
    });
    assert.equal(server.address().address, '127.0.0.1');
    return {
      ready: { manifestUrl: `http://127.0.0.1:${server.address().port}/manifest`, kind: production ? 'production' : 'sdk-fixture' },
      async snapshot() {
        const permissions = config.scenario === 'bot-install' ? null : await approvedPermissions();
        return { connected: [...connected], permissions, voice: !!voice && !voice.isClosed,
          humanPeers: voice?.humanParticipantCount ?? 0, receiving: voice?.isReceivingAudio ?? false, receivedPackets };
      },
      async joinVoice(value) {
        assert.ok(value && typeof value.serverId === 'string' && typeof value.channelId === 'string');
        await approvedPermissions(value.serverId);
        assert.ok(connected.has(value.serverId), 'The bot has not authenticated with this QA server.');
        voice = await bot.joinVoice(value.serverId, value.channelId, config.scenario === 'voice-receive' ? { receiveAudio: true } : {});
        assert.ok(!voice.isClosed && voice.humanParticipantCount > 0);
        if (config.scenario === 'voice-receive') receive(voice);
        else if (!production) await voice.writeOpus(Uint8Array.from([0xf8, 0xff, 0xfe]));
        return { joined: true };
      },
      close,
    };
  } catch (error) { await close(); throw error; }
}

const stop = () => stopping ??= (async () => {
  await starting?.catch(() => {});
  if (service) await service.close();
  process.send?.({ type: 'qa-closed' });
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
process.once('disconnect', () => { void stop(); });
process.once('SIGINT', () => { void stop(); });
process.once('SIGTERM', () => { void stop(); });
process.on('message', message => {
  if (!message || message.runId !== config.runId) return;
  if (message.type === 'qa-stop') { void stop(); return; }
  void (async () => {
    let value;
    if (message.type === 'qa-ping') value = { alive: !!service && !stopping };
    else if (message.type === 'qa-snapshot' && service) value = await service.snapshot();
    else if (message.type === 'qa-seed-members' && service?.seedMembers) value = await service.seedMembers(message.value);
    else if (message.type === 'qa-seed-roles' && service?.seedRoles) value = await service.seedRoles();
    else if (message.type === 'qa-seed-empty-forum' && service?.seedEmptyForum) value = await service.seedEmptyForum();
    else if (message.type === 'qa-seed-forum' && service?.seedForum) value = await service.seedForum(message.value);
    else if (message.type === 'qa-seed-pictures' && service?.seedPictures) value = await service.seedPictures();
    else if (message.type === 'qa-seed-files' && service?.seedFiles) value = await service.seedFiles();
    else if (message.type === 'qa-seed-chat-history' && service?.seedChatHistory) value = await service.seedChatHistory();
    else if (message.type === 'qa-seed-live-form' && service?.seedLiveForm) value = await service.seedLiveForm(message.value);
    else if (message.type === 'qa-join-voice' && service?.joinVoice) value = await service.joinVoice(message.value);
    else throw new Error('Unsupported QA service request.');
    process.send?.({ type: 'qa-response', id: message.id, value });
  })().catch(error => process.send?.({ type: 'qa-response', id: message.id, error: error.message }));
});
starting = (async () => {
  service = await (config.role === 'server' ? startServer() : startBot());
  if (stopping) return;
  process.send?.({ type: 'qa-service-ready', value: service.ready });
})().catch(async error => {
  process.send?.({ type: 'qa-failed', error: error.message });
  if (service) await service.close();
  process.exit(1);
});
