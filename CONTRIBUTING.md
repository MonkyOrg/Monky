# Contribuindo com o Monky

***Português** · [English](CONTRIBUTING.en.md)*

Obrigado pelo interesse! Este documento explica como propor ideias, votar no que
vem primeiro e — se você quiser codar — como abrir um PR que entra sem atrito.

O Monky é GPL-3.0-or-later e o desenvolvimento acontece todo em público, nas
[Issues](https://github.com/MonkyOrg/Monky/issues).

---

## 🗳️ A forma mais fácil de ajudar: dizer o que você quer

Você **não precisa saber programar** para influenciar o rumo do projeto. O que
entra em cada ciclo é decidido pelos votos da comunidade.

### Propor uma ideia

Abra uma discussão em
**[Discussions › Ideas](https://github.com/MonkyOrg/Monky/discussions/categories/ideas)**.

Duas regras que fazem a votação funcionar:

1. **Procure antes de postar.** Se a ideia já existe, vote nela em vez de abrir
   outra — duas propostas iguais dividem os votos e as duas perdem.
2. **Uma ideia por discussão.** Numa lista com cinco pedidos ninguém consegue
   dizer que concorda com o terceiro e discorda do quinto.

### Votar

Use o **botão de upvote** (⬆️) da discussão. É ele que conta — reações 👍 nos
comentários não entram no ranking.

Vote com honestidade: votos inflados por contas novas ou pedidos de mutirão são
descartados. O objetivo é medir o que as pessoas realmente querem, não quem
consegue mobilizar mais gente.

### O ciclo: como um voto vira código

Toda ideia carrega um label que diz em que pé ela está:

| Label | Significa |
|---|---|
| `ideia` | Aberta para votos e discussão |
| `planejado` | Selecionada — já virou issue |
| `em-andamento` | Alguém está implementando |
| `entregue` | Está em uma release publicada |
| `fora-de-escopo` | Não vamos fazer — sempre com o motivo explicado |

**Na primeira semana de cada mês**, as ideias em votação são revisadas. As **três
mais votadas** que tiverem **pelo menos 5 votos** são selecionadas: viram issues
com escopo e critérios de aceite e recebem o label `planejado`. Dali seguem o
fluxo normal: implementação → PR → release → validação → entrega.

O piso de 5 votos existe para o ciclo não promover ruído em meses parados — se
nenhuma ideia alcançar o piso, nenhuma é selecionada e todas continuam
acumulando votos para o mês seguinte. Votos não zeram entre ciclos.

Uma ideia não selecionada **não é recusada** — ela continua em votação. Só recebe
`fora-de-escopo` quando há uma decisão explícita de não fazer, sempre com o
motivo escrito na discussão.

Duas coisas que assumimos como compromisso:

- **Voto alto não é promessa automática.** Uma ideia muito votada pode ser
  recusada se conflitar com o que o Monky é — P2P, self-hosted, sem
  servidor central e sem coleta de dados. Quando isso acontecer, o motivo é
  escrito na discussão, não deixamos morrer no silêncio.
- **O status volta para a discussão.** Se nada nunca muda de label, a votação
  vira teatro e as pessoas param de votar. Fechar esse ciclo é obrigação de quem
  mantém o projeto.

### Reportar um bug

Bugs começam em **[Discussions › Bug Reports](https://github.com/MonkyOrg/Monky/discussions/categories/bug-reports)**, não em Issues.

O caminho é: você relata → alguém do projeto confirma que reproduz → vira uma
issue com o label `bug` e entra na fila de correção.

Esse passo de confirmação existe para separar defeito de configuração de rede,
de versão antiga ou de mal-entendido — coisas que consomem a fila sem serem
bugs. Relate mesmo assim quando estiver em dúvida: descobrir que não era bug
também é resultado.

**Não há votação em bug.** A categoria existe para triagem, não para disputa de
popularidade: um problema confirmado é corrigido independente de quantas
pessoas votaram nele. Voto vale para ideias, onde a pergunta é *o que fazer
primeiro* — num bug a pergunta é apenas *isso está quebrado?*.

---

## 💻 Contribuindo com código

### Rodando o projeto

Requisitos: **Node.js 22+**, npm e as ferramentas de build nativas da sua
plataforma (os módulos nativos usam C++: Python 3.11 x64 e Visual Studio
**2022 (17.x)** no Windows, Xcode Command Line Tools no macOS). O preparo de
captura usa um seletor compartilhado de v143/MSVC 14.30–14.44, ATL/MFC e SDK
10.0.26100.0 com servicing mínimo 10.0.26100.3323; não escolhe VS2026/latest.

```bash
git clone https://github.com/MonkyOrg/Monky.git
cd Monky
npm ci
npm run build
npm start
```

Na UI, use as duas abas **Telas** e **Janelas**. Selecione uma janela antes de
escolher **Captura de janela (WGC)** (padrão) ou **Captura de jogo (hook)**.
Não há aba Jogos nem detecção automática de jogos; selecionar fonte ou método
não executa probe/hook antes de confirmar o compartilhamento.

O compartilhamento nativo no Windows x64 implementa janela/monitor por WGC e
Game Capture explícito, com H.264 por AMD AMF ou NVIDIA NVENC e WebRTC fixado.
Consulte o [guia do módulo](apps/client/native/screen-share/README.md) para
ATL/MFC/Windows SDK, recompilar os addons para o Electron correto e executar
`prepare:native-screen` antes de testar ou empacotar. `npm ci` e
`npm run build` sozinhos não preparam o SDK/runtime. O Main verifica a fonte
somente após confirmação; hardware desconhecido aparece com probe pendente,
não qualificado. Não há fallback automático de captura para Chromium/software,
AV1 ou outra fonte; o limite atual de adapter 0 também vale para NVENC.
No primeiro preparo, ou se mudarem as fontes do addon ou o Electron, siga
`buildScreenAudio.cjs` no guia, depois de `prepare:native-screen`: ele usa
`node-gyp` local, o Electron instalado e a mesma seleção VS2022/MSVC/SDK.
O preparo de `screen-share` não gera esse addon; um `screen_audio.node` antigo
pode não ter as funções de monitor/identidade ou ACKs PCM. Se já está compatível,
uma atualização somente de scripts/TypeScript não exige recompilá-lo novamente.

Para redistribuir um build, inclua as licenças, o código da mesma tag e
`monky-native-sources-<versao>.tar.xz` com seu manifesto JSON, gerados por
`npm run pack:native-sources -- --version=<versao>` após o preparo completo.
O guia detalha o conteúdo OBS/NVENC/hooks, a reconstrução e o requisito de
`publicationReady: true`; não substitua os helpers fixados por downloads
autônomos de compatibilidade. `npm run package` usa electron-builder e gera
`release\win-unpacked\Monky.exe` e `release\Monky-Windows.zip`.

Durante o desenvolvimento, em dois terminais:

```bash
npm run dev:server   # servidor WebSocket + SQLite
npm run dev:client   # app Electron com rebuild
```

Testes:

```bash
npm run test --workspace=apps/server   # testes do servidor
npm test                               # tudo, incluindo os testes de versionamento
```

O Monky CLI vive em `apps/server/src/cli/` e é empacotado à parte:

```bash
npm run pack:cli     # gera o tarball que vai para a release
```

Para experimentar o CLI sem mexer nos seus servidores reais, aponte a variável
`MONKY_HOME` para uma pasta descartável — é lá que fica o registro de servidores
da máquina.

### App móvel (Android e iOS)

O app do celular fica em `apps/mobile`, em React Native (Expo SDK 58), sobre o
núcleo compartilhado `packages/client-core`. Ele tem `package-lock.json`
próprio e fica fora dos workspaces da raiz, então o `npm ci` do desktop não
baixa nada dele. Para gerar o APK você precisa de **JDK 17** e do **Android SDK**
(com `ANDROID_HOME` apontando para ele); no Windows, instale também o CMake
3.31 do SDK (`cmake;3.31.6`), cujo ninja aceita os caminhos longos do build.

```bash
npm run build:mobile-deps        # compila shared, dm e client-core, que o app importa
cd apps/mobile
npm ci
npm test                         # tipos e testes do app
npm run android                  # gera apps/mobile/dist/Monky-<versão>-android.apk
npm run ios                      # só no macOS: gera apps/mobile/dist/Monky-<versão>-ios.ipa, sem assinatura
```

`npm run android -- --arch=x86_64` gera só para o emulador, bem mais rápido. O
APK sai assinado com a chave de depuração, bom para testar; a release assina
com a chave das variáveis `MONKY_ANDROID_*` (veja `scripts/buildAndroid.cjs`).
No emulador, o computador é `10.0.2.2`: um servidor de teste em
`--port 3917` aparece no celular como `10.0.2.2:3917`. O compartilhamento de
tela do celular usa o encoder H.264 de hardware, que o emulador não tem: lá o
botão aparece desativado com o motivo, e o envio só se testa num aparelho
físico. Notificações push ainda não existem: dependem das credenciais do
Firebase (Android) e da Apple (iOS). O iOS só compila no
macOS, com Xcode 26.4 ou mais novo e CocoaPods. O `.ipa` sai sem assinatura da Apple: o iPhone o
instala pelo AltStore ou pelo Sideloadly; TestFlight e App Store exigem o Apple
Developer Program. O CI gera o APK e o `.ipa` a cada PR (artefatos do job), e a
release publica os dois.

### QA preparado, sem pular o alvo do teste

Use `npm run qa -- <cenário>` para compilar esta branch e abrir **o aplicativo real**
com servidor, perfil, identidade e dados descartáveis próprios. `npm start` e a
instalação continuam inalterados. Nada é copiado do perfil instalado.

| Cenário | O que já fica preparado | O que não é pulado |
|---|---|---|
| `connected` (padrão) | Identidade nova, autenticação como primeiro administrador, canais, mensagem de exemplo, foto e banner do servidor e os cargos personalizados `QA Moderador` (QA Ana) e `QA Convidado` (QA Bruno) | A funcionalidade que será exercitada no chat |
| `empty-forum` | Fórum e chat vazios, 20 membros incluindo você, 10 cargos incluindo os padrões e eventos habilitados | Busca sem threads e rolagem de membros/cargos na visibilidade privada |
| `server-settings` | O mesmo, com Geral nas configurações reais aberto | Alterar/aplicar configurações |
| `voice` | Usuário mutado, dispositivos sintéticos e segundo participante SDK por P2P real | Teste de voz; `/qa-miniapp` oferece um miniapp na chamada, a ser aberto com o consentimento real; a fixture é identificada e não simula música de produção |
| `voice-receive` | Fixture SDK com permissão somente para ouvir, usuário mutado e indicadores reais na sala | `/qa-listen` alterna a escuta; desmutar envia áudio sintético, sem captura física nem gravação |
| `home` | Identidade nova e introdução concluída; Home sem servidores salvos | Navegação/adição na Home e entrada no servidor |
| `login` | Home com endereço local, apelido e senha de teste preenchidos | Enviar o formulário e autenticar |
| `bot-install` | Servidor conectado e URL do bot preenchida nas configurações | Instalar/vincular o bot |
| `tool-consent` | Bot instalado, catálogo registrado e comando local preenchido | Escolher o comando, consentir e preparar ferramentas |
| `updates` | Identidade nova, o app se apresentando como uma beta acima de todas as releases com tag (`MONKY_SIM_VERSION`), canal beta ligado, um servidor hospedado pelo próprio app (`QA Hospedado`) e Configurações abertas em **Sobre e Updates** | Escolher e instalar uma versão anterior. Em desenvolvimento a instalação para no download, com o aviso de que o app não é empacotado |
| `music` | MonkyBot de produção, voz e preparação local real | Consentimento humano obrigatório; só fica pronto após autorização e ferramentas verificadas. A música não é executada automaticamente |

```powershell
npm run qa -- server-settings
npm run qa -- empty-forum
npm run qa -- voice
npm run qa -- voice-receive
npm run qa -- bot-install --bot=fixture
npm run qa -- tool-consent --bot=fixture
npm run qa -- updates
npm run qa -- music --bot-root="C:\Projetos\MonkyBot"
npm run qa -- connected --smoke
npm run qa -- connected --real-media
npm run qa -- connected --two-clients --bot-root="C:\Projetos\MonkyBot"
npm run qa -- connected --two-clients --in-voice
npm run qa -- connected --two-clients --in-voice --watching
npm run qa -- connected --two-clients --in-voice --watching --camera
npm run qa -- connected --two-clients --voice-invite
npm run qa -- connected --in-voice --sfu
npm run qa -- connected --two-clients --with-files
npm run qa -- connected --two-clients --invite
```

`--bot=fixture` é uma fixture SDK claramente identificada, nunca substituição do
MonkyBot. `--bot-root` usa os comandos compilados reais de um checkout explícito
de `@monky/bot`, com protocolo compatível; compile esse checkout antes, sem copiar
suas chaves, registros ou consentimentos. O launcher não instala dependências nem
mascara bot, manifest ou ferramenta ausentes.

O módulo compilado `dist\commands\index.js` do MonkyBot precisa exportar
`registerAllCommands` e a mesma `requestedCapabilities` usada por seu próprio
`BotClient`: QA não inventa a declaração de produção. Nos cenários preparados,
o owner realiza o preview real e aprova as capacidades declaradas via instalação
autorizada. A fixture solicita apenas comandos e execução local, mais publicação
de voz, miniapps e armazenamento no aparelho em `voice` ou recepção em `voice-receive`. Neste último, o bot conta pacotes
sem guardar seu conteúdo e não mostra proibição de transmitir, pois não solicita
essa capacidade. Mute/deafen administrativo ainda exibe o respectivo bloqueio.
O `/qa-miniapp` tem contador compartilhado, som, dados guardados no aparelho e uma
tentativa de abrir a câmera, que deve ser recusada; a opção `platforms` escolhe as
plataformas declaradas, para ver o aviso e o bloqueio no computador, na web e no celular.
`/qa-local-consent` também permite exercitar a preparação de comandos
sem conceder consentimento local automaticamente. `bot-install` deixa instalação
e revisão pendentes; permissão
do servidor nunca substitui o consentimento local de `tool-consent`/`music`.

Para testar a admissão do bot na chamada, use `connected --bot-root=...`, não
`voice`/`voice-receive`/`music`: esses cenários já colocam o bot na voz.

`connected --two-clients` abre duas instâncias reais: **QA Host**, dono do servidor,
e **QA Espectador**, membro comum. Elas usam perfis e identidades distintos no mesmo
servidor descartável, com 60 mensagens de exemplo no `qa-chat` para testar rolagem e o aviso de
digitação. Sem `--in-voice`, ambas abrem no fim desse histórico; `QA_READY` só sai
depois de conferir que o chat tem rolagem e a última mensagem está visível.
A segunda não ganha permissões administrativas, não repete os
dados de exemplo e não reinstala o bot, e publica uma mensagem no canal de texto
para o dono ter a mensagem de outra pessoa sobre a qual agir. Com `--bot-root`, ambas recebem o catálogo
real já instalado pelo dono. Entre manualmente na mesma sala de voz nas duas
janelas para testar `/browser`: o invocador controla o site e o outro vê a imagem,
sem controle remoto. O launcher não executa o comando nem concede consentimento
local. Fechar uma janela deixa a outra aberta para verificar a retirada do host;
fechar ambas ou usar `Ctrl+C` encerra o servidor e o bot e apaga os dois perfis.

`--in-voice` (só com `connected`) coloca cada instância na primeira sala de voz,
com o microfone mutado, antes do **QA_READY**. Assim as ações que só existem na
chamada (expulsar ou mover alguém, chamar a atenção, volume por pessoa) já ficam
prontas para testar. Com `--two-clients`, dono e membro ficam na mesma chamada.
Os participantes recebem um status de exemplo com emoji e tag `QA STATUS`.
A janela do membro já abre com o próprio card em foco e o dono na miniatura,
para conferir nome e avatar sem sobreposição, com o status no hover da miniatura.

`--voice-invite` (com `--two-clients`, sem `--in-voice`) deixa o **QA Host** na
primeira sala de voz, com o microfone mutado, e o **QA Espectador** online fora
dela, com os dois já amigos. Use-o para o que depende de uma pessoa na chamada e
outra fora: chamar para o canal de voz, ver onde um amigo está e o tempo da
chamada.

`--watching` (com `--two-clients --in-voice`) faz o **QA Host** compartilhar duas
telas sem som, o monitor e a própria janela, e o **QA Espectador** assistir às duas
no palco antes do **QA_READY**. Use-o para o que só existe assistindo transmissões,
como parar de assistir uma entre várias. O launcher captura só o monitor e a janela
do próprio Monky, sem trazer outro aplicativo para frente.
Para testar a escolha de áudio ao adicionar um jogo, acrescente `--screen-audio`:
o monitor passa a compartilhar também o som do computador com o espectador local,
e o **QA_READY** confirma `ready.screenAudio: true`. Sem essa opção, as duas telas
continuam sem som.
O codec das telas segue a escolha automática do app; `--screen-codec=h264` (ou
`av1`) escolhe outro nas configurações do **QA Host**, como alguém faria em
Qualidade e compartilhamento, no encoder de hardware. Use `h264` para o que só
acontece no H.264 Main, como um celular Android assistindo à tela do computador.
Acrescente `--camera` para o **QA Host** também ligar a câmera sintética: o
**QA Espectador** abre com o monitor e a câmera dele em foco, prontos para testar a
organização do foco (câmera flutuando sobre a tela, destaque, lado a lado). Não
combina com `--real-media`: a câmera real só liga por ação de quem testa.

`--sfu` (só com `connected`) sobe o servidor no modo de voz SFU: voz e telas
passam pelo servidor, e não P2P. Use-o para o que só acontece no SFU, como a tela
da versão web vista pelo receptor nativo do desktop. O **QA_READY** traz em `invite`
um convite do servidor descartável: com `npm run dev:web --workspace=apps/client`
rodando, abra o endereço da versão web seguido do fragmento do convite
(`http://localhost:5174/#~...`) para entrar com um segundo participante.

`--with-files` (só com `connected`) publica 17 arquivos no `qa-chat` por QA Ana,
QA Bruno e QA Carla: gravações, imagens, um PDF, um ZIP, um `.exe` (que pede
confirmação para abrir) e um backup de 400 MB. Os downloads desse servidor saem a
20 MB/s, como numa conexão de verdade, para dar tempo de acompanhar o progresso. O limite de armazenamento fica com 93% em uso, acima dos
75% em que a lista de arquivos das configurações do servidor marca os próximos a
serem apagados; enviar um arquivo de uns 40 MB faz a limpeza automática apagá-los.

`--invite` (com `connected --two-clients`) prepara o teste de um convite do começo
ao fim: **QA Host** está no servidor e **QA Espectador** espera na Home, ainda fora
dele. O servidor passa a atender em todos os endereços do computador, inclusive na
rede local, porque o convite leva os endereços reais. Copie o convite no **QA Host** e
cole em **+** › **Entrar por convite** no **QA Espectador**.

Aguarde **QA_READY**, não apenas a abertura da janela. O launcher confere que a
janela está visível no modo interativo e oculta em `--smoke`. Servidor, autenticação,
mensagem persistida, catálogo e peer de voz são conferidos conforme o cenário.
Os serviços usam loopback (menos com `--invite`), não anunciam na LAN, e os dados ficam exclusivamente
em `.qa\runs\<id-curto>`, apagados ao encerrar. Cada cliente usa o subdiretório
`client` de um run próprio. Fechar a janela (ambas em `--two-clients`) ou usar `Ctrl+C`
encerra os processos próprios; falhas de inicialização também fazem essa limpeza.

`--smoke` verifica a prontidão com janela oculta e encerra tudo. Música de produção
não pode aprovar consentimento sem pessoa: nesse modo ela falha claramente se a
preparação depender de autorização. Após um build, `npm run test:qa` cobre o
launcher e os cenários reais; `node scripts\qa.js connected --smoke` reutiliza
esse build sem recompilar.

No CI do macOS, os testes reais usam um Keychain temporário desbloqueado, com
restauração ao final. A identidade continua passando pelo `safeStorage` do
aplicativo; a preparação não desliga a criptografia para evitar prompts.
O processo Electron preserva `HOME` no macOS para acessar esse serviço do sistema.
Perfil, identidade, cache e `MONKY_HOME` continuam nos caminhos explícitos de QA;
os workers de servidor/bot mantêm também `HOME` isolado.

Por padrão, esse modo usa captura sintética, inclusive na janela interativa.
Para avaliar câmera e microfone físicos, use explicitamente `--real-media`:
o perfil e o servidor continuam isolados, a câmera só abre por ação do usuário
e o microfone começa mutado. A opção não pode ser combinada com `--smoke`;
não encerre outro aplicativo para liberar um dispositivo ocupado.

Esse modo desliga atualizações automáticas, descoberta LAN e atalhos globais.
**Não o use para testar essas etapas, identidade ou onboarding**:
use `npm start` com outro `--user-data-dir` isolado
e realize explicitamente a etapa sob teste. O cenário `voice` não substitui QA
com duas máquinas para problemas de rede, dispositivos ou SFU.

### Antes de começar a codar

**Trabalhe a partir de uma issue.** Se o que você quer fazer ainda não é uma
issue, abra a discussão primeiro — evita você investir tempo em algo que seria
recusado no PR por estar fora do escopo do projeto.

**Se a issue não estiver clara, pergunte antes.** Requisitos ambíguos, critérios
de aceite vagos ou decisões de design em aberto viram retrabalho garantido.
Nunca assuma — comente na issue e espere a resposta.

**Não pegue issues marcadas como bloqueadas.** Se você acha que uma delas
deveria andar, comente nela explicando o porquê antes de começar.

### Abrindo o PR

A `main` é protegida — todo merge passa por PR com squash.

**Ramifique sempre da `main` atualizada**, nunca da branch em que você estava:

```bash
git checkout main && git pull        # antes de criar a branch
git checkout -b feat/minha-mudanca
# ... commits ...
git push -u origin feat/minha-mudanca
```

Ramificar de uma branch com PR aberto faz o seu PR arrastar os commits dela no
diff, e os dois passam a depender um do outro para mergear. Se a sua mudança
realmente depende de outro PR aberto, combine o empilhamento antes de ramificar.

Prefixos de branch e commit seguem [Conventional Commits](https://www.conventionalcommits.org/):
`feat:`, `fix:`, `refactor:`, `docs:`, `chore:`, `ci:`. Referencie a issue no
título quando houver: `fix(voice): restaura microfone ao des-ensurdecer (#89)`.

**O tipo do commit decide a versão publicada** — não é só convenção de nome. O
workflow de release lê as mensagens desde a última tag e calcula o SemVer
sozinho:

| Mensagem do commit | Efeito na versão |
|---|---|
| `feat:`, `feature:`, `minor:` | **minor** — `1.X.0` |
| qualquer tipo com `!` (`feat!:`, `fix!:`, …), `major:`, ou `BREAKING CHANGE:` no corpo | **major** — `X.0.0` |
| qualquer outra coisa (`fix:`, `docs:`, `chore:`, `refactor:`…) | **patch** — `1.0.X` |

Com escopo, prefira a forma convencional `feat(chat)!:`. O cálculo também aceita
o marcador antes do escopo (`feat!(chat):`) em mensagens existentes, inclusive nos
itens de squash, para não perder uma mudança incompatível nem seu `BREAKING CHANGE`.

Repare que **patch é o padrão**: um commit sem tipo, `docs:` ou `chore:` também
soma um patch. Mas o tipo só decide o tamanho do salto; **quem decide se há
salto são os arquivos**. Um commit gera versão quando muda arquivo de aplicação
ou de dependência — os mesmos que exigem nota de release — ou quando traz uma
nota nova em `release-notes/`. Um commit só de CI, scripts, testes ou
documentação não publica nada e também não conta no número da próxima versão.
Se uma mudança de build ou de CI precisa chegar a quem usa o Monky, inclua uma
nota de release: é ela que gera a versão.

**Cada commit que gera versão move o número, um de cada vez.** A conta não
pega só o tipo mais alto do intervalo: um PR com três `fix:` leva `1.0.0` a
`1.0.3`, e um com duas `feat:` seguidas de três `fix:` leva a `1.2.3`. Como os
saltos são aplicados na ordem em que os commits foram feitos, a ordem importa —
uma `feat:` depois de um `fix:` zera o patch que ele tinha acabado de somar.

Isso vale mesmo com **squash**, que é como a `main` recebe todo PR. O merge
colapsa o PR num commit só, mas o GitHub mantém a lista dos commits originais no
corpo da mensagem, e é ela que é lida. Se você reescrever esse corpo à mão e
apagar a lista, o PR inteiro volta a valer um salto só — o do título.

A conta parte da **última release publicada, betas inclusive**. Ou seja, uma
`feat:` mergeada logo depois da beta `1.1.0-beta` sai como `1.2.0-beta`, e não
como um segundo beta da mesma `1.1.0`.

Betas são publicadas como `vX.Y.Z-beta`, sem contador: como a base muda a cada
release, não existe uma segunda beta da mesma versão para numerar.

Se a sua mudança quebra a compatibilidade entre cliente e servidor, ela
**precisa** sair como major. Marcar uma breaking change como `feat:` publica uma
minor, e quem atualizar só um dos lados fica sem conseguir conectar.

### Notas da versão: dois públicos, dois textos

O **changelog técnico do GitHub** continua vindo dos commits: mantenha os
detalhes, as referências `#123:` no corpo e as informações de compatibilidade.
O **resumo mostrado no app** vem de arquivos separados, escritos para quem usa
o Monky, não para quem desenvolve.

Para uma mudança visível no app, adicione um arquivo novo em
`release-notes/`, como `release-notes/617-copy-version.json`:

```json
{
  "group": "novidades",
  "pt-BR": "Quer compartilhar sua versão do Monky? Clique nela para copiar. Sem decorar os números!",
  "en": "Need to share your Monky version? Click it to copy. No need to memorize the numbers!"
}
```

- Use `novidades`, `correcoes` ou `outros`; grupos vazios não aparecem.
- Escreva nos **dois idiomas**, com até 280 caracteres por texto. Conte o que a
  pessoa pode fazer ou o incômodo que deixou de existir. Seja breve, natural e
  levemente divertido, sem inventar benefícios.
- Não inclua números de issues, links, código ou instruções de implementação.
  Mudanças apenas internas podem ficar só no changelog técnico.
- Mantenha os arquivos publicados: **não os renomeie nem reaproveite** para uma
  mudança nova. O gerador lê os arquivos adicionados entre a tag anterior e o
  `HEAD`; promover uma beta usa a tag estável anterior e reúne as notas das betas.
  Arquivos ainda não commitados não entram na geração de uma release.

`node scripts/test-changelog.js` valida o formato e os arquivos de notas.
O CI também exige pelo menos **uma nota nova e bilíngue no próprio PR** quando
ele altera arquivos de aplicação em `apps/` ou `packages/`, dependências da raiz
ou patches. A regra é conservadora e independe do título do PR: editar uma nota
antiga não conta. Documentação, testes/fixtures e infraestrutura isolados não
precisam inventar novidades. Descreva o efeito real e inclua notas para todas
as mudanças relevantes; o CI verifica presença e formato, não a qualidade do texto.
Confira os commits da sua branch com:

```bash
node scripts/check-client-release-notes.js --base origin/main --head HEAD --merge-base
```

A comparação usa o ancestral comum para não confundir mudanças recentes da
`main` com alterações do PR. A release repete a checagem no intervalo da tag
anterior antes de compilar; promoções de betas antigas preservam o fluxo legado.
Falhas ao ler o Git ou notas inválidas interrompem a checagem.

`scripts/generate-changelog.js` publica as traduções em um bloco de dados oculto
na descrição da release, separado do `Changelog` técnico. O cliente continua
buscando a tag instalada pela API do GitHub, sem serviço de tradução.
Releases antigas exibem uma contagem de mudanças identificada como resumo e
um botão para os detalhes no GitHub; não tentamos traduzir commits automaticamente.

### O que o CI verifica

Todo PR roda o workflow de **CI**. Além do build, ele tem verificações que barram
o merge e costumam pegar de surpresa quem não as conhece:

- **Build check (win/mac)** — exige o empacotamento com `electron-builder --dir`
  nas duas plataformas, sem publicar, a suíte DOM (três partes no Windows e
  duas no macOS) e a validação nativa no hardware Apple Silicon e Intel. Pega regressão
  de módulo nativo antes do merge.
- **Docs traduzidos em sincronia** — toda página em `docs-site/` precisa do par
  PT/EN. Adicionar só um dos idiomas reprova o PR.
- **Site do Monky** — compila o site em todo PR. Link interno quebrado ou erro no
  tema reprova o `Build check` antes do merge.
- **Mudança de protocolo exige release major** — mexer no `PROTOCOL_VERSION` sem
  marcar a mudança como major reprova. Cliente e servidor exigem igualdade
  exata, então subir o protocolo é sempre breaking change.
- **Slug dos templates de discussão** — confere que os templates continuam
  apontando para categorias que existem.

Um limite conhecido: **configuração de assinatura do macOS não é validável pelo
CI**, porque o `Build check (mac)` roda `--dir`, que pula a assinatura por
completo. Só a release exercita esse caminho; veja
[Certificado de assinatura do macOS](#certificado-de-assinatura-do-macos).

**PR só de documentação ou do site** roda apenas o `Docs traduzidos em sincronia`
e o `Site do Monky`. O job `Classificar mudanças` (`scripts/ci-changes.cjs`)
compara o PR com a base e só pula os testes do app quando todo arquivo alterado é
Markdown da raiz ou de `docs/`, parte de `docs-site/` (páginas, tema, imagens,
vídeos, fontes e geradores) ou ferramenta que grava o app para o site
(`scripts/docs-screenshots*` e `scripts/docs-videos.js`). Em `docs-site/`, rodam
tudo os instaladores do SDK em `public/` e as páginas que os testes leem
(`bots-desenvolvimento.md`, `cli.md` e `verificar-releases.md`). `apps/`,
`packages/`, `.github/`, `release-notes/` e o resto de `scripts/` também rodam
tudo. Os demais checks obrigatórios aparecem aprovados como não aplicáveis. Na
dúvida, e sempre em execução manual, o CI roda tudo.

Os checks obrigatórios da `main` exigem que o PR esteja atualizado com a base.
Quando outro PR entra primeiro, o resultado anterior não basta para liberar o
merge: atualize a branch e aguarde o novo CI. Isso não apaga o histórico verde
nem atualiza sua branch automaticamente. A aprovação de outro revisor continua
obrigatória; um merge administrativo é uma exceção, não o fluxo normal.

### CI local (opcional)

`npm run ci:local` executa nesta máquina os comandos do CI que fazem sentido
fora de um runner descartável. Usá-lo antes do PR é opcional: quem valida o PR
é o CI do GitHub. Ele lê os passos de `.github/workflows/ci.yml`
e a suíte DOM de `scripts/test-client-dom.cjs`, continua depois de cada falha e
termina listando o que falhou, com o caminho do log de cada passo. A base padrão
é `git merge-base origin/main HEAD`. Passe opções depois de `--`:

- `--title "<título do PR>"` confere a regra de release major do protocolo;
- `--only <regex>` roda só os passos cujo `estágio rótulo` combina, por exemplo
  `npm run ci:local -- --only dom`;
- `--package` inclui o `electron-builder --dir`.

A execução completa leva dezenas de minutos. Para reproduzir uma falha do CI,
use `--only` com os passos que cobrem os arquivos alterados.

Passos que só rodam num runner descartável, como o clipboard real e a exportação
do artefato, aparecem como **PULADO (só CI)**. Se a branch só muda documentação ou o site,
todos os estágios menos `docs` e `site` aparecem como pulados, como no CI. Sem `npm run prepare:native-screen`,
os testes nativos também aparecem como pulados, não como falha. O E2E de execução local
(estágio `local-e2e`) aparece como pulado até existir o FFmpeg fixado de teste
(`node scripts/fixture-ffmpeg.cjs ensure`) ou `MONKY_WORKER_TEST_FFMPEG`. No fim, ele
confere que os passos não deixaram arquivos novos no checkout, porque o CI só
exporta o build de um checkout limpo; essa conferência roda mesmo com `--only`. No CI, cada
parte da suíte DOM também executa tudo e lista **todas** as falhas no fim
(`FALHAS: ...`): corrija todas antes do próximo push.

### Descreva como testar

No PR (ou na issue), inclua duas seções em PT-BR:

- **Como foi implementado** — resumo técnico: arquivos e áreas alteradas,
  decisões relevantes.
- **Como testar** — passo a passo para o QA validar: cenários, resultado
  esperado e casos de borda.

Isso não é burocracia: quem valida a mudança testa a partir do **build
publicado**, não do seu ambiente. Sem o passo a passo, a validação trava.

### Depois do merge

O push na `main` dispara o workflow **Release** automaticamente. O CI guarda por
sete dias builds separados de Windows, macOS e CLI/SDK, sem `node_modules`,
credenciais ou instaladores assinados. A release reutiliza somente artefatos de
uma execução aprovada do PR integrado: confere a origem, a tentativa da execução,
o SHA-256 do ZIP e de cada arquivo, o lockfile, a plataforma e a árvore Git completa.
Assets do renderer sem extensão usam nomes sem ponto final, inclusive as licenças;
a exportação e a extração rejeitam caminhos ambíguos no Windows.
Comparar a árvore, e não apenas o SHA do commit, permite o squash sem aceitar
código diferente do testado. A release também grava no cache da `main` o
runtime nativo e as fontes correspondentes aprovados, com as chaves exatas
registradas pelo CI, sem compilar: o próximo PR com as mesmas entradas nativas
os reaproveita depois de verificá-los de novo. Como um PR só lê os caches da
`main`, nunca os de outro PR, o workflow **Warm CI caches** grava ali, a cada
push na `main`, os SDKs e o CMake fixados do Light e o worker do mediasoup
verificado, com as mesmas chaves do CI; quando eles já existem, só os consulta.

O artefato Windows inclui os arquivos gerados `LICENSE` e
`THIRD_PARTY_NOTICES` na raiz do módulo `screen-share`, além de `licenses/`,
binários e fontes correspondentes. Todos são obrigatórios e têm hashes
verificados: um checkout limpo da release não pode depender de avisos legais
que sobraram da compilação no runner do CI.

A release ainda instala dependências, aplica a versão final, gera os instaladores
e tarballs, testa o SDK empacotado e assina/publica os arquivos. As fontes nativas
correspondentes também vêm do CI: o `.tar.xz` é verificado e reutilizado byte a byte,
sem recompilar o runtime nem recomprimir os fontes. O manifesto externo de esquema
2 vincula a versão/commit da release ao `archiveManifest` original do CI, que
permanece dentro do arquivo. Ambos precisam representar a mesma árvore Git, a
não ser que o CI tenha reaproveitado o arquivo de outro commit com as mesmas
entradas nativas commitadas: nesse caso, a chave `nativeSourceKey` recalculada a
partir do commit publicado precisa ser igual à do arquivo.

Artefatos ausentes ou expirados usam o build original com aviso no resumo do
workflow; promoções de betas anteriores à otimização também são suportadas.
Falhas de API, integridade, ambiente ou divergência de código interrompem a release,
sem fallback silencioso. Uma nova beta sem PR integrado ou sem CI aprovado não
é publicada. Reexecutar apenas jobs que falharam pode deixar artefatos de tentativas
diferentes. A release seleciona a maior tentativa disponível por variante dentro
da mesma execução aprovada e valida o manifesto contra a tentativa que produziu
cada artefato, não contra a última tentativa global. Não é preciso reexecutar o
CI inteiro apenas para manter o reaproveitamento.

A validação do usuário só começa **depois que a release estiver publicada** —
nunca só após o merge. A otimização reduz trabalho duplicado na release; o PR
continua executando todos os testes e pode precisar de nova execução ao atualizar
a base.

### Certificado de assinatura do macOS

O macOS guarda as permissões concedidas ao Monky (Gravação de Tela, Microfone,
Câmera) pela identidade de assinatura do app. Uma assinatura ad-hoc muda a cada
build, e cada atualização perderia essas permissões. Por isso a release do macOS
assina com o certificado dos secrets `MAC_CSC_LINK` e `MAC_CSC_KEY_PASSWORD`. Ele
pode ser autoassinado; o que importa é ser **sempre o mesmo**.

Para criá-lo, uma única vez, num Mac ou Linux com OpenSSL:

```bash
node scripts/create-mac-signing-certificate.js --out ~/Monky-mac-signing
gh secret set MAC_CSC_LINK < ~/Monky-mac-signing/monky-mac-signing.p12.base64
gh secret set MAC_CSC_KEY_PASSWORD < ~/Monky-mac-signing/monky-mac-signing-password.txt
```

- Guarde o `.p12` e a senha num gerenciador de senhas e apague a pasta. O
  certificado vale por 20 anos; perdê-lo ou trocá-lo obriga todos os usuários
  do macOS a autorizar o Monky de novo.
- Trate-o como credencial: quem tiver a chave consegue assinar um app que o
  macOS trata como o Monky, com as permissões já concedidas.
- Sem o secret, a release do macOS sai ad-hoc, com um aviso no resumo do
  workflow. Um certificado inválido faz o build do macOS falhar, em vez de
  publicar uma versão que perderia as permissões.
- Só o build do macOS recebe esses secrets: o electron-builder também assinaria o
  instalador do Windows com o `CSC_LINK`, e o atualizador do Windows recusaria as
  versões seguintes.
- O Gatekeeper não reconhece esse certificado, então a primeira instalação
  continua exigindo a liberação descrita em
  [Download](docs-site/download.md#depois-de-baixar). Só um Apple Developer ID
  com notarização muda isso. Sem ele, a assinatura dispensa o carimbo de tempo
  da Apple, que só a notarização exige e que somaria vários minutos à release.

### Chave de assinatura do Android

O Android só instala uma versão por cima da anterior quando as duas têm a mesma
assinatura. Uma release com outra chave obrigaria todo mundo a desinstalar o
app, perdendo a identidade e as configurações do celular. Por isso a release do
Android assina com a chave dos secrets `MONKY_ANDROID_*` do ambiente `release`,
sempre a mesma.

Para criá-la, uma única vez, com o JDK 17:

```bash
node scripts/create-android-signing-key.js --out ~/Monky-android-signing
gh secret set MONKY_ANDROID_KEYSTORE_BASE64 --env release < ~/Monky-android-signing/monky-android-release.keystore.base64
gh secret set MONKY_ANDROID_KEYSTORE_PASSWORD --env release < ~/Monky-android-signing/monky-android-keystore-password.txt
gh secret set MONKY_ANDROID_KEY_PASSWORD --env release < ~/Monky-android-signing/monky-android-keystore-password.txt
gh secret set MONKY_ANDROID_KEY_ALIAS --env release --body monky
```

- Guarde o keystore e a senha num gerenciador de senhas e apague a pasta. A chave
  vale por 30 anos; perdê-la impede qualquer atualização de instalar por cima.
- Trate-a como credencial: quem tiver a chave consegue publicar um APK que o
  Android aceita como atualização do Monky.
- No PowerShell, passe os arquivos com `cmd /c "gh secret set ... < arquivo"`: o
  pipe do PowerShell acrescenta uma quebra de linha, que entraria na senha.
- Sem os secrets, a release sai sem APK, com um aviso no workflow: um APK com a
  chave de depuração nunca poderia ser atualizado.

> 🤖 Se você é um agente de IA trabalhando neste repositório, o fluxo completo e
> obrigatório está em [`AGENTS.md`](AGENTS.md).

---

## 🧭 O que o Monky é (e o que não é)

Ajuda a calibrar propostas antes de escrevê-las:

- **É** um app de voz, vídeo, tela e chat **P2P** com servidor **self-hosted**,
  para grupos pequenos de amigos.
- **É** privado por construção: sem servidor central, sem conta obrigatória, sem
  telemetria, sem coleta de dados.
- **Não é** uma alternativa ao Discord em escala — o WebRTC mesh é ótimo para
  poucos participantes e ruim para dezenas.
- **Não é** um SaaS. Não haverá infraestrutura hospedada por nós que as pessoas
  precisem usar.

Propostas que exigem servidor central, cadastro ou coleta de dados vão contra a
razão de existir do projeto e serão recusadas — mesmo que sejam boas ideias em
abstrato.

---

## 📜 Licença

Ao contribuir, você concorda que sua contribuição será licenciada sob a
[GNU GPL versão 3 ou posterior](LICENSE) do projeto. Preserve os avisos de
copyright e as licenças de terceiros; a integração com libobs não os substitui.
