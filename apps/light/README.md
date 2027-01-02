# Monky Light

[English](README.en.md)

Núcleo nativo **headless** do Monky Light, em desenvolvimento. Conecta ao servidor
Monky e participa de chamadas de voz P2P e SFU, sem janela ou navegador residente.
Já existe uma interface de bandeja (`--tray`), com janelas de chat e de
configurações; o instalador do Windows sai nas versões beta do Monky.

O núcleo não depende de Electron, Node ou webview em tempo de execução. Node é
uma ferramenta de construção: compila o `@monky/shared` e gera os contratos C++
antes da compilação nativa. Os alvos são Windows x64 e macOS 12+ Intel/Apple
Silicon. A execução local disponível foi em Windows; a matriz macOS está
preparada no CI, mas não substitui a qualificação real dessas plataformas.

## Construção

Pré-requisitos de desenvolvimento:

- Node.js 22 ou superior e as dependências npm do monorepo.
- CMake 3.28 a 3.31. A dependência SDP fixada ainda não é compatível com CMake 4.
- Windows x64: Visual Studio 2022/Build Tools com ferramentas C++ e Windows SDK.
  O script também encontra o CMake incluído no Visual Studio.
- macOS 12 ou superior: ferramentas de desenvolvimento do Xcode e CMake. Intel e Apple Silicon
  usam diretórios de construção separados.

Execute na raiz do repositório:

```powershell
npm run build:light
```

No macOS, selecione a arquitetura quando necessário:

```text
npm run build:light -- --arch x64
npm run build:light -- --arch arm64
```

Os resultados ficam em `apps\light\build\windows-x64`, `macos-x64` ou
`macos-arm64`. A configuração usada pelo script é `Release`. Para selecionar um
CMake fora do `PATH`, defina `MONKY_LIGHT_CMAKE` com o caminho do executável.
`--version 1.2.3` grava a versão que o sistema mostra nas propriedades do
programa; sem ela, fica `0.0.0`, que marca uma construção fora de release.

O ícone (`resources/monky-light.ico` e `.icns`) é desenhado a partir do logotipo
do Monky por `node scripts/generate-light-icons.js`.

### Testar sem compilar

Cada execução do CI guarda por 7 dias o Light que passou nos testes, em
*Artifacts*: `monky-light-windows-x64`, `monky-light-macos-x64` e
`monky-light-macos-arm64`. É preciso estar conectado ao GitHub para baixar. Não é
uma release: nada ali é assinado.

- **Windows:** extraia e abra `monky-light.exe`. Se o SmartScreen avisar, use
  *Mais informações › Executar assim mesmo*. O mesmo pacote traz o instalador
  (veja *Instalador do Windows*).
- **macOS:** extraia o `monky-light.zip` de dentro do pacote e libere o
  aplicativo antes de abrir: `xattr -dr com.apple.quarantine monky-light.app`.

Para não usar o perfil de verdade, defina `MONKY_LIGHT_PROFILE` com uma pasta
descartável antes de abrir (veja *Abrir como aplicativo*).

## Executar o núcleo

Use um servidor descartável da mesma branch/versão do protocolo e um perfil
exclusivo do Light, nunca o perfil do Monky instalado. A pasta pai do perfil
precisa existir; a última pasta é criada pelo programa. Exemplo no Windows
(ajuste o endereço para o servidor local que iniciou):

```powershell
& .\apps\light\build\windows-x64\bin\monky-light.exe `
  --profile "$env:LOCALAPPDATA\Monky-Light-development" `
  --server ws://127.0.0.1:8080 --nickname Light
```

O executável macOS fica dentro do bundle `monky-light.app`, em `bin` no diretório
da arquitetura. Execute o binário do bundle em um terminal para manter stdin e
stdout disponíveis. O bundle declara a finalidade de acesso ao microfone.

`--help` lista as opções. `--tray` adiciona a interface de bandeja, descrita
adiante. `--channel` aceita o ID de um canal de voz;
`--muted`/`--deafened` aplicam as preferências desde a entrada. Se o servidor
exigir senha, forneça `MONKY_LIGHT_PASSWORD` no ambiente do processo, não na
linha de comando. Ela não é salva no perfil.

`--server` também aceita um link de convite do Monky (`https://monkyweb.vercel.app/convite/<nome>#~…`
ou `monky://#~…`), lido como o app desktop o lê: o Light entra no endereço do
convite, usa a senha do convite quando `MONKY_LIGHT_PASSWORD` não está definida
e, se o convite trouxer a chave de identidade do servidor, espera essa chave.
É assim que o Light volta a entrar num servidor cuja chave mudou (veja abaixo).
Quando o convite traz vários endereços do servidor, o Light usa só o principal.
Um link de canal entra só no servidor: o Light ignora o canal do link, e a
chamada continua sendo escolhida por `--channel`, pelo comando `join` ou pela
bandeja.

A saída contém eventos JSON, incluindo `authenticated` com o nome do servidor
a lista de canais e, em `occupants`, quem está em cada canal de voz visível.
`channels-changed` chega quando a lista de canais muda, e `voice-occupancy`, com
`occupants` inteiro, quando alguém entra, sai, troca de canal ou muda de mute.
Digite um objeto JSON por linha no terminal, usando o ID recebido:

```json
{"command":"channels"}
{"command":"join","channelId":"ID-DO-CANAL"}
{"command":"mute","enabled":true}
{"command":"deafen","enabled":false}
{"command":"devices"}
{"command":"set-input","deviceId":"ID-DO-DISPOSITIVO"}
{"command":"set-output","deviceId":null}
{"command":"set-input-mode","mode":"push_to_talk"}
{"command":"ptt","active":true}
{"command":"set-volume","sessionId":"ID-DA-SESSAO","volume":150}
{"command":"set-language","language":"pt-BR"}
{"command":"chat-history","channelId":"ID-DO-CANAL-DE-TEXTO"}
{"command":"chat-send","channelId":"ID-DO-CANAL-DE-TEXTO","content":"oi"}
{"command":"stats","id":"minha-consulta"}
{"command":"leave"}
{"command":"reconnect"}
{"command":"quit"}
```

`enabled:false` desfaz mute/deafen. Restrições impostas pelo servidor continuam
valendo, assim como a permissão de falar do canal: sem ela, o microfone fica
fechado. `voice-policy` traz a política em vigor (`muted`, `deafened`,
`serverMuted`, `serverDeafened`, `permissionMuted`, `suppressMicrophone` e
`suppressPlayback`), no mesmo formato do `policy` de `state`. `stats` consulta
dispositivos e RTP sob demanda; não há coleta periódica de telemetria no núcleo.
EOF, Ctrl+C e `quit` encerram conexão e mídia. No Windows, fechar a janela do
console ou perder quem lê os eventos também sai da chamada e faz logout no
servidor; no segundo caso, o processo termina com código 1. Fechar o console
termina com código 0, também no Windows 10 e no Windows Server 2022, que desligam
o console fechado antes de o Light terminar o logout.

### Dispositivos de áudio

`devices` responde com `audio-devices`: entradas e saídas físicas (`id` e
`name`) e a preferência salva. A lista é criada sob demanda, em uma thread
temporária, e libera o módulo de áudio logo em seguida; fora de uma chamada
nenhum dispositivo permanece aberto. No Windows, o `id` é o endpoint ID do Core
Audio. O ADM do macOS não expõe identificador, então o nome é usado nesse caso.

`set-input`/`set-output` recebem o `id` de um dispositivo listado, ou `null` para
seguir o dispositivo padrão do sistema. A escolha é salva em
`monky-light-settings.json` no perfil e vale imediatamente se houver chamada,
reiniciando apenas a direção alterada. Mute e deafen continuam valendo: a troca
nunca reabre um microfone interrompido. Cada mudança efetiva gera
`audio-device-selected` com o dispositivo pedido, o dispositivo em uso e `fallback`.

Se o dispositivo escolhido não estiver presente (removido, desativado ou nunca
conectado), a chamada usa o padrão do sistema com `fallback:true`, sem falhar.
As notificações de dispositivos do Windows e do macOS são por evento, sem
polling; após uma rajada de mudanças o núcleo emite `audio-devices-changed`,
reaplica a preferência e volta ao dispositivo escolhido quando ele é
reconectado. O Windows usa o ADM Core Audio (`kWindowsCoreAudio2`) com reinício
automático do fluxo. Remoção e reconexão de dispositivos no macOS ainda precisam
de qualificação em um Mac.

No macOS, a autorização do microfone é solicitada apenas quando uma chamada
precisa transmitir. Enquanto a permissão está pendente, é possível receber
áudio, sair da chamada e encerrar o aplicativo. Uma recusa mantém o microfone
mutado e gera `microphone-error`; não tenta contornar as configurações do sistema.
O fluxo de permissão do macOS ainda requer execução em um Mac.

### Indicador de fala e push-to-talk

Durante uma chamada, o núcleo emite `speaking` com `sessionId` e
`speaking:true|false` sempre que alguém, inclusive o próprio usuário, começa ou
para de falar. Como no cliente completo, isso **não** é publicado no servidor:
cada cliente deduz quem fala a partir do áudio.

- **Participantes remotos:** o nível vem do cabeçalho RTP (RFC 6464) que o
  remetente já envia, consultado a cada 100 ms. Nada é decodificado ou medido
  à parte. Enquanto o usuário está em deafen, ninguém aparece falando.
- **Próprio usuário:** o nível é medido na captura bruta, antes do cancelamento
  de eco e da supressão de ruído. Ruído de fundo acima de -40 dBov conta
  como fala.
- Um som acima de -40 dBov é fala, e abaixo de -70 dBov não é. Entre os dois, ele
  precisa ficar 10 dB acima do ruído de fundo da própria pessoa, que é o nível
  mais baixo dos últimos 2 a 4 segundos. Assim, uma voz baixa aparece e um
  microfone sem filtro de ruído não fica aceso o tempo todo. A fala só termina
  após 400 ms sem fala, para não piscar entre palavras.
- A amostragem só existe durante a chamada; fora dela nenhuma thread acorda.

`set-input-mode` escolhe `voice_activity` (padrão: transmite sempre) ou
`push_to_talk` e salva a escolha no perfil. Em push-to-talk, `ptt` com
`active:true`/`false` abre e fecha a transmissão. O núcleo não captura teclas:
o atalho global é responsabilidade de quem controla o processo; a bandeja
ainda não tem atalhos globais. A captura continua aberta enquanto a tecla está solta, então
pressionar tem efeito imediato. A faixa envia silêncio, e o próprio usuário não
aparece falando. Mute, deafen e restrições do servidor continuam valendo mesmo
com a tecla pressionada. Trocar de modo ou sair da chamada solta a tecla.
`ptt` fora do modo push-to-talk é recusado.

### Volume por participante

`set-volume` ajusta de 0 a 200% o volume com que você ouve uma sessão de voz
(`sessionId` da lista de participantes), como o controle deslizante do cliente
completo. É uma preferência local: o servidor e os outros participantes não
sabem dela. A escolha é salva no perfil, vale imediatamente na chamada atual e
nas próximas, inclusive em P2P e SFU, e gera `participant-volume`. `stats` traz
em `userVolumes` os volumes diferentes de 100 das sessões da chamada atual.

O ganho é aplicado pelo próprio WebRTC ao fluxo decodificado, antes da mixagem:
não há processamento extra, e 100% não custa nada. Voltar a 100 apaga a entrada.
O perfil guarda até 256 sessões com volume alterado; acima disso, `set-volume`
é recusado até que alguma volte a 100.

### Chat de texto

O chat é **lido sob demanda**. Enquanto nada o abre, as mensagens que o
servidor transmite a todos são descartadas no transporte, antes de serem
interpretadas, como já acontece com o soundboard: um servidor movimentado não
custa nada a um Light que ninguém está lendo.

- `chat-history` (`channelId`, opcional `before` em ms e `limit` até 100,
  padrão 50) responde com `chat-history` e as mensagens, da mais antiga para a
  mais recente. Para paginar, passe em `before` o `createdAt` da mais antiga.
- `chat-send` (`channelId`, `content`) responde com `chat-sent` quando o
  servidor guardou a mensagem. Cada envio leva um `clientMessageId` (recurso
  `chat-delivery`), então o servidor nunca grava a mesma mensagem duas vezes.
  Uma recusa, como falta de permissão ou texto longo demais, volta como
  `command-error` com o `code` do servidor, sem derrubar a sessão.
- Os dois comandos ligam a leitura. A partir daí chegam `chat-message` (nova,
  inclusive as suas) e `chat-message-updated` (editada ou apagada) de todos os
  canais de texto que você pode ler. `chat-watch` com `enabled:false` volta a
  descartar tudo.
- As mensagens chegam reduzidas ao que uma interface de texto mostra: `id`,
  `channelId`, `userId`, `author`, `content`, `createdAt` e, quando existirem,
  `editedAt`, `deletedAt` (com `content` vazio), os nomes dos anexos, a
  resposta citada, `forwarded` e as marcas de sistema e de bot. Reações,
  enquetes, blocos e o conteúdo dos anexos ficam de fora.
- O chat não depende da chamada: entrar, sair ou trocar de sala não cancela um
  histórico ou envio pendente. Só a queda da conexão os encerra.

O chat ocupa a parte de baixo da janela principal, com a escolha do canal, a
conversa, `Carregar mensagens antigas` e o campo da mensagem (Enter envia). Ele só
existe enquanto a janela está aberta: fechá-la descarta as mensagens da memória e
manda `chat-watch false`. O chat guarda até 500 mensagens do canal aberto, e uma
mensagem nova é acrescentada ao fim do texto, sem redesenhar a conversa. Depois de
uma reconexão, o canal aberto é lido de novo. As recusas do servidor aparecem na
própria janela, não como balão.

## Abrir como aplicativo

Sem nenhum argumento (duplo clique, Finder ou atalho), o Light abre a janela
principal e o ícone da bandeja, sem console. Na primeira vez, uma janela pequena pede o link de
convite ou o endereço do servidor, o apelido e, se o servidor pedir, a senha.
Nas próximas aberturas ele conecta direto ao último servidor.
`Trocar de servidor…`, na janela ou na bandeja, encerra a conexão atual e reabre a janela
no mesmo processo.

- **Perfil:** `%LOCALAPPDATA%\Monky Light\Profile` no Windows e
  `~/Library/Application Support/Monky Light/Profile` no macOS, separado de
  qualquer perfil passado por `--profile`. Para desenvolvimento e QA, aponte
  `MONKY_LIGHT_PROFILE` para uma pasta descartável absoluta; nunca use o perfil
  de uma instalação real.
- **O que é salvo:** só o endereço `ws(s)://` e o apelido, em
  `monky-light-settings.json`. Um link de convite é reduzido ao endereço: a
  chave do servidor fica fixada no primeiro contato, e a senha **nunca** vai
  para o disco. Num servidor com senha, cada abertura conecta sem ela; ao
  recusar, o servidor faz a janela reabrir no campo da senha, mantendo o resto.
- **Recusas que a janela resolve** reabrem a janela com o motivo, em vez de só
  um alerta na bandeja: senha errada (`AUTH_INVALID_PASSWORD`), apelido em uso
  (`NICKNAME_ALREADY_EXISTS`) ou recusado (`NICKNAME_INVALID`).
- **A janela confere** o que o núcleo recusaria: campos vazios, endereço que
  não é convite nem `ws://`/`wss://` e apelido acima do limite compartilhado
  (32 unidades, contadas como o servidor conta). O motivo aparece na própria
  janela, e o campo a corrigir recebe o foco.
- **Sem leitor de console**, os eventos vão só para a bandeja e nada é lido do
  stdin; a ausência do console não encerra o núcleo como acontece no modo de
  linha de comando.
- **Outra cópia aberta:** o perfil continua com lock exclusivo. Uma segunda
  abertura mostra um aviso e encerra, sem tocar na primeira.
- No Windows, o executável ainda é de console, mas a partir do Windows 11 24H2 o
  duplo clique não abre nenhum. Nas versões anteriores, um console aparece por um
  instante e o Light o solta logo em seguida. Um console compartilhado com o
  terminal que o iniciou é mantido. Para usar argumentos, abra pelo terminal: no
  24H2, um atalho com argumentos roda sem console.

- **Iniciar com o sistema**, desligado por padrão, registra este executável com
  `--background`, que abre só a bandeja, para abrir no login: um valor em
  `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` no Windows e um
  LaunchAgent `~/Library/LaunchAgents/org.monky.light.plist` no macOS (vale a
  partir do próximo login; funciona desde o macOS 12). O item só aparece
  marcado quando o registro aponta para este mesmo executável, e não é
  oferecido com `MONKY_LIGHT_PROFILE`, para um build de desenvolvimento nunca
  se registrar com o perfil real.

Qualquer outro argumento mantém o comportamento de linha de comando documentado
acima, inclusive sem `--tray`.

## Interface de bandeja

`--tray` adiciona o ícone na área de notificação do Windows ou na barra de status
do macOS. O controle por stdin continua valendo, então o mesmo processo serve
para uso e para QA: o terminal mostra os eventos correspondentes a cada clique.

Os laços de eventos das plataformas exigem a thread principal do processo: o
`NSApplication` do macOS só funciona nela e o *message pump* do Windows precisa
da thread que criou a janela. Por isso, com `--tray` a interface fica na thread
principal e o laço do núcleo passa para uma thread trabalhadora. Sem `--tray` o
núcleo mantém a thread principal, exatamente como o cliente já qualificado.

A bandeja não consulta o núcleo: ela reconstrói o estado a partir dos mesmos
eventos JSON impressos no stdout e envia os mesmos comandos aceitos no stdin, com
a mesma validação e as mesmas respostas `command-accepted`/`command-error`. Não
há segundo caminho de consulta nem cópia paralela do estado da sessão.

O menu é montado na hora em que abre e descartado ao fechar; nada fica
renderizando entre as ativações. Ele traz:

- o estado da sessão e da chamada, com o canal atual;
- os canais de voz do servidor, com o canal atual marcado, e `Sair do canal`;
- mute e deafen, marcados e desabilitados quando a restrição é do servidor ou
  quando o canal não permite falar;
- `Apertar para falar`, que alterna o modo de entrada e mostra a tecla;
- `Na chamada`, com cada participante, quem está falando e o volume, em
  predefinições de 0 a 200%;
- `Dispositivos de áudio`, com entrada, saída e `Padrão do sistema`;
- `Abrir o Monky Light`, que abre a janela principal;
- `Chat de texto…`, que abre a janela principal no campo da mensagem;
- `Configurações…`, que abre o painel de configurações;
- `Reconectar agora`, `Trocar de servidor…` e `Iniciar com o sistema` (os dois
  só quando aberto como aplicativo) e `Sair do Monky Light`.

Em menu nativo, escolha exclusiva (canal, dispositivo) usa marca de rádio e
liga/desliga usa marca de seleção: são os equivalentes nativos do card
selecionável e do switch da interface web. O painel de configurações usa switches.

O ícone reflete o estado com as mesmas cores do cliente completo: cinza
desconectado, accent conectado sem chamada, verde em chamada, verde claro
enquanto você fala e vermelho com uma barra diagonal quando mudo ou silenciado.
Só a sua fala redesenha o ícone; a de outras pessoas aparece na janela principal
enquanto ela está aberta, e no menu ao abri-lo. Ele é desenhado em tempo de execução e
**não** reutiliza o ícone do Monky completo, porque uma edição não deve se passar
pela outra; a identidade própria do Light faz parte da distribuição, ainda não
implementada. No macOS o ícone é um símbolo de sistema em modo *template*, que
acompanha a aparência da barra de menus.

A lista de dispositivos é pedida quando a sessão fica utilizável e a cada
`audio-devices-changed`, nunca em intervalo fixo: enumerar abre o módulo de áudio
por instantes e o libera em seguida. A lista de canais também chega por evento.
`channels-changed` passou a ser emitido quando um canal de voz é criado,
renomeado ou apagado, porque antes isso só era visível consultando `state`
repetidamente, o que uma interface não deve fazer.

Erros aparecem como notificação de balão no Windows e como primeira linha do menu
no macOS: notificação nativa no macOS exige bundle assinado e autorizado, o que
pertence à etapa de distribuição. A dica do ícone e o rótulo de acessibilidade
carregam o estado atual, para o leitor de tela não anunciar apenas "ícone".

O idioma acompanha o do sistema operacional, entre português e inglês, até ser
escolhido no painel de configurações.

### Janela principal

Segue a organização clássica de um cliente de voz, com o servidor em árvore e o
chat embaixo. Abre junto com o aplicativo. No Windows, um clique no ícone da
bandeja a traz de volta, e o botão direito abre o menu; no macOS, ela está no menu.

- **Em cima:** mute e deafen em switches, desativados quando a restrição é do
  servidor; configurações, reconectar e trocar de servidor (este, desativado
  quando o Light foi aberto pela linha de comando).
- **Árvore:** o servidor, os canais de voz e, dentro de cada um, quem está nele,
  mesmo sem você ter entrado. O ícone e o texto dizem quem está mudo ou sem ouvir
  e, na sua chamada, quem está falando. O seu canal fica em negrito.
- **Duplo clique, Enter ou `Entrar`** entra no canal; `Sair do canal` sai. O botão
  direito, ou a tecla de menu no Windows, traz as mesmas ações e, em uma pessoa da
  sua chamada, o volume dela.
- **Chat** e, no rodapé, o estado da sessão e da chamada.

Fechar a janela não encerra o Light, e a própria janela avisa. Como o painel, ela
não guarda estado e só existe enquanto está aberta: só então a fala e a entrada de
outras pessoas acordam a interface. Os dispositivos ficam nas configurações.

### Aviso de versão nova

No Windows, um Light publicado pergunta ao GitHub quais são as últimas versões do
Monky: ao abrir e, depois, a cada 12 horas. Sem resposta, tenta de novo em uma hora.
Quando há uma versão mais nova **que traz o instalador do Light**, ele avisa uma vez
com um balão e oferece `Baixar a versão …` no alto da janela principal e no menu do
ícone. O navegador baixa o instalador; nada é instalado sozinho.

- A pergunta usa o HTTPS e o proxy do Windows, roda em uma thread que só existe
  enquanto espera e não leva nada do perfil nem do servidor. Como em qualquer
  acesso, o GitHub vê o endereço IP.
- O link é montado pelo Light a partir da versão validada, nunca copiado da resposta.
- Uma construção sem versão (`0.0.0`, como a do CI) não pergunta nada. O macOS também
  não, porque ainda não tem instalador.

### Painel de configurações

`Configurações…` abre uma janela nativa que só existe enquanto está aberta, com:

- **Idioma:** `Padrão do sistema`, português ou inglês. Vale na hora para a
  bandeja, o painel e o chat aberto, e nas próximas aberturas também para a
  janela de conexão.
- **Entrada e saída de áudio**, as mesmas listas da bandeja.
- **Apertar para falar**, com `Alterar tecla…`, que espera você apertar a tecla
  ou um botão lateral do mouse sobre a janela, e `Remover tecla`.
- **Iniciar com o sistema**, desativado e com o motivo quando o Light foi aberto
  pela linha de comando ou com `MONKY_LIGHT_PROFILE`.

O painel não guarda estado: ele desenha o mesmo que a bandeja e envia os mesmos
comandos, então uma mudança recusada volta ao valor em uso. O núcleo emite
`settings` ao iniciar e a cada preferência salva (`language`, `inputMode`,
`pushToTalkKey`, `inputDeviceId`, `outputDeviceId`), por isso o painel também
funciona com o servidor fora do ar. `set-language` aceita `pt-BR`, `en` ou `null`.

### Atalho do apertar para falar

A tecla é escolhida no painel de configurações ou com `--ptt-key` e salva no perfil: `A`–`Z`, `0`–`9`,
`F1`–`F24`, `Mouse4`, `Mouse5` (botões laterais), `RightControl`, `RightAlt`,
`RightShift`, `Backquote`, `Insert` ou `Pause`. Não há tecla padrão, para não
tomar uma tecla que a pessoa usa em jogo; sem tecla, o item do menu diz como
escolher. Caps Lock e Num Lock ficam de fora porque segurá-los altera o estado
deles no sistema. O macOS não informa `F21`–`F24` nem `Pause`; o menu avisa.

O atalho é observado **só enquanto pode transmitir**: em chamada e no modo
apertar para falar. Fora disso nada é instalado e não há custo. A tecla nunca é
consumida, então continua funcionando no aplicativo em primeiro plano, e a
repetição automática do teclado vira um único aperto.

- **Windows:** hook de baixo nível do teclado ou, para `Mouse4`/`Mouse5`, do
  mouse, instalado na thread da interface. O hook de mouse é chamado a cada
  movimento do ponteiro, por isso só existe quando a tecla é um botão.
- **macOS:** monitor global de eventos do AppKit. O sistema só entrega teclas a
  um aplicativo autorizado em *Ajustes do Sistema › Privacidade e Segurança ›
  Acessibilidade*; o Light pede a autorização uma vez e mostra o aviso no menu.
  Os botões do mouse não exigem essa autorização. O atalho no macOS ainda
  precisa de qualificação em um Mac.

### Instalador do Windows

`scripts/package-light.js` monta `Monky-Light-<versão>-win-x64-setup.exe` com o
executável que passou nos testes, a partir de `resources/installer.nsi` e do mesmo
NSIS que gera o instalador do Monky completo.

Cada versão beta do Monky publica esse instalador, com a mesma versão e os mesmos
checksums assinados. O job `light` do `release.yml` compila de novo, para gravar a
versão, e instala, atualiza e remove antes de publicar. Se algo falhar, a beta sai
sem o Light e a execução mostra um aviso. A versão estável ainda não o inclui. O
instalador não tem certificado do Windows, então o SmartScreen pode avisar.

- Instala só para o usuário atual, sem pedir administrador, em
  `%LOCALAPPDATA%\Programs\Monky Light`, com atalho no Menu Iniciar. Pasta,
  registro e atalho são próprios: o Monky completo não é tocado.
- Instalar de novo atualiza. Com o Light aberto, o instalador e o desinstalador
  pedem para encerrá-lo, porque fechar sozinho poderia derrubar uma chamada. Em
  modo silencioso (`/S`), desistem com o código 2.
- Desinstalar remove o que foi instalado e o início com o sistema, mas **mantém o
  perfil** (`%LOCALAPPDATA%\Monky Light\Profile`), onde fica a identidade.

O teste `test/installer.test.cjs` instala e remove de verdade, por isso só roda no
CI. No macOS ainda não há instalador.

## Contratos compartilhados

`scripts\generate-light-contracts.js` gera `generated\protocol.hpp` em cada
diretório de construção, diretamente das exportações compiladas do
`@monky/shared`. O cabeçalho contém versão do protocolo, tipos de mensagem,
códigos de erro, limites e intervalos de reconexão.

Não edite o cabeçalho gerado nem copie números de versão ou tipos de mensagem
para o código nativo. A geração não substitui a validação dos payloads ou a
implementação da máquina de estados do cliente.

```powershell
npm run test:light:scripts
```

O CI prepara execuções nativas em Windows, macOS Intel e macOS Apple Silicon.
As versões das ferramentas vêm de `buildTools` em `dependencies.json`; o cache
contém os arquivos de download, que continuam sujeitos à validação por hash.

## Identidade e isolamento de perfil

`ProfileIdentity` é o proprietário da identidade da instalação. Recebe um caminho
absoluto, cria somente a pasta final quando necessário e exige que a pasta pai
já exista. Mantém a chave de assinatura e o lock durante toda a sua vida.

O arquivo público `monky-light.json` guarda versão do formato, chave pública e
um `deviceId` aleatório independente da chave. Não contém seed, chave privada ou
senha. Metadados inconsistentes, arquivos pendentes ou a ausência de um dos
componentes da identidade exigem recuperação explícita, nunca recriação silenciosa.
Diretórios com arquivos de outros aplicativos são recusados.

`monky-light-settings.json` guarda apenas preferências do usuário (hoje, os
dispositivos de áudio, o modo de entrada e o volume de cada participante) e nunca participa da validação da identidade. É
substituído de forma atômica sob o lock do perfil. Configurações inválidas ou
ilegíveis geram `warning`, usam os padrões e são substituídas no próximo
salvamento; uma gravação interrompida das configurações não exige recuperação.

`monky-light-servers.json` guarda a chave de identidade de cada servidor (por
endereço `--server`), fixada no primeiro login protegido. A assinatura do login
fica vinculada a essa chave, e o Light se recusa a entrar, sem tentar de novo,
num servidor que apresente outra chave, nenhuma chave depois de já ter
apresentado uma, ou a chave fixada para outro endereço do perfil (veja
[a assinatura vale para um servidor só](https://monkyorg.github.io/Monky/arquitetura.html#a-assinatura-vale-para-um-servidor-so)).
Um arquivo de chaves ilegível nunca é recriado: ele exige recuperação explícita,
para não reabrir a confiança do primeiro contato em silêncio.

Como no app desktop, só um convite troca uma chave fixada: passar em `--server`
um convite novo que traga a chave nova faz o Light aceitá-la e fixá-la no lugar
da antiga. Um convite que traga a chave fixada para **outro** endereço do perfil
é recusado, como no desktop, porque um servidor pode estar repassando o login
daquele. O Light não tem "Adicionar endereço": um mesmo servidor alcançado por
dois endereços precisa de um perfil para cada um.

`IdentityStore` requer um diretório de perfil absoluto e já existente. Mantém um
lock exclusivo durante sua vida e armazena uma seed Ed25519 de 32 bytes com
DPAPI por usuário no Windows ou Keychain no macOS. Os métodos devem ser chamados
de forma serializada, e o chamador deve limpar os buffers de seed que possuir.

Identidade ausente é diferente de identidade inválida, bloqueada ou inacessível:
estas últimas situações geram erro, nunca uma substituição automática.
`save()` cria uma identidade nova e não sobrescreve uma existente. Recuperação,
importação e migração não fazem parte dessa API.

No Windows, `identity.dpapi.pending` indica uma gravação interrompida e exige
recuperação explícita. No macOS, cada `IdentityStore` mantém o Keychain padrão
selecionado na construção e restringe consultas e criação a ele, sem alterar a
lista de busca ou o padrão do usuário. A primeira abertura desabilita a UI do
Keychain legado para todo o processo headless, uma única vez: esse backend não
respeita os flags de UI por consulta do Keychain de proteção de dados. O cofre
precisa estar desbloqueado e legível, e `save()` também exige permissão de escrita.
Desbloqueio ou autorização devem ser feitos fora do processo antes de tentar
novamente. Keychains não relacionados, mesmo bloqueados, não interferem.
O serviço é `org.monky.light.identity.ed25519-seed.v1`, e a conta é o caminho
canônico do perfil. Mover o diretório ou reabrir com outro Keychain padrão exige
tratamento explícito de migração/recuperação; chaves não são movidas nem substituídas.

O executável de cenários da plataforma cria subdiretórios descartáveis e remove
apenas os arquivos e registros de Keychain que pertencem a eles. No Windows:

```powershell
npm run build:light -- --target monky-light-platform-test
& .\apps\light\build\windows-x64\bin\monky-light-platform-test.exe .\apps\light\build\windows-x64
```

No macOS, o executável fica em `bin` no diretório da arquitetura selecionada.
Passe esse diretório de construção existente como argumento; não use perfis
do Monky instalado nem servidores/dados de produção.
Os cenários de isolamento criam Keychains descartáveis, bloqueiam somente esses
Keychains e restauram o padrão e a lista de busca ao sair. Execute-os sem outros
testes de Keychain em paralelo. Em CI sem interface, prepare antes um Keychain
descartável como padrão, desbloqueado e gravável; restaure a configuração anterior
e exclua somente esse Keychain ao terminar.

Para os cenários nativos disponíveis, incluindo compatibilidade da assinatura
com o verificador usado pelo servidor:

```powershell
npm run test:light:native
```

## Conexão, voz e ciclo de vida

O transporte usa WinHTTP no Windows e Foundation no macOS, preservando a
validação TLS do sistema e recusando redirecionamentos. Mensagens recebidas são
limitadas por mensagem completa, inclusive quando fragmentadas; o limite inicial
de 8 MiB comporta os broadcasts opcionais de soundboard sem interpretá-los como voz.
No macOS, a exceção ATS do bundle permite `ws://` para os endereços definidos
pelo usuário, que não podem ser listados antecipadamente. Isso não desativa a
validação de certificados/hostname em `wss://`; prefira conexões criptografadas
fora de uma rede local confiável. O fixture de transporte usa a mesma política
de bundle, com identificador separado.

`ApplicationLoop` concentra eventos e prazos em uma thread, com fila limitada.
Quando não há trabalho nem prazo, aguarda uma notificação, sem polling.
Mensagens que este cliente não lê, como o áudio da soundboard (até ~4 MiB cada),
são descartadas pelo tipo antes de entrar na fila. Se a entrada da rede passar da
parte da fila reservada a ela, porque o núcleo atrasou (por exemplo, com o console
travado), uma mensagem se perde: o núcleo abre uma nova conexão e volta à chamada,
em vez de encerrar o processo.
`ConsoleControl` entrega linhas de entrada e sinais de encerramento; sua
destruição cancela leituras bloqueadas antes de liberar os callbacks. No Windows,
fechar a janela do console segura o processo enquanto o núcleo sai da chamada e
faz logout; quem encerra o processo é o próprio `main`, com o código de saída
dele. Enquanto usa o console, o Light desliga a seleção por clique (QuickEdit),
que travaria o núcleo até a seleção acabar, e a devolve ao sair. Selecionar por
*Editar › Marcar*, no menu da janela, continua possível e ainda trava.

`ProtocolSession` confirma a admissão antes de criar mídia, reconcilia a lista
de participantes e correlaciona respostas por conexão, geração, ID e tipo.
Reconectar preserva a identidade; expulsões cancelam a intenção de voltar à
chamada, e um move do servidor só é seguido durante uma chamada ou a entrada
nela, com um único pedido de entrada na sala nova, sem `VOICE_LEAVE` da antiga,
como faz o cliente completo. Enquanto um pedido de entrada espera resposta, o
aviso de que o Light saiu da sala pedida só pode ser de uma estada anterior (uma
saída processada antes, como ao sair e voltar à mesma sala, ou a sala de onde o
pedido de um move cruzado o tirou) e não encerra a entrada: vale a resposta do
pedido. Se a sala pedida sai da lista do Light antes da resposta, ele desiste da
entrada com `VOICE_LEAVE`, para o servidor não guardar a presença que o pedido
de um move anterior criou. O mesmo vale para a resposta de admissão de um pedido
já abandonado, como o que um kick cruzou: sem outra entrada ou chamada em
andamento, o Light manda `VOICE_LEAVE`. Como o servidor encerra a chamada em
qualquer sala, esse `VOICE_LEAVE` nunca sai com outra entrada a caminho.
Alterações P2P/SFU seguem o protocolo do servidor, sem fallback oculto. A
leitura do protocolo é tolerante (`protocol_reader`): só os campos que o Light
usa são exigidos, e valores novos das listas que o servidor amplia (tipos de
canal, status, saúde da chamada, tipos de sinal) não recusam a sessão. Só canais
`VOICE` recebem chamada.

`VoiceEngine` mantém ADM, processamento de áudio e fábrica WebRTC apenas durante
a chamada. Mute interrompe a captura real; deafen interrompe captura e reprodução.
Sem a permissão de falar do canal, o microfone fica fechado; em P2P, o áudio de
quem não pode falar também não é reproduzido.
Falhas de SDP/ICE de um participante P2P são isoladas daquele participante. No
SFU vale o mesmo para um microfone que não pode ser recebido: o consumer criado
no servidor é encerrado e a chamada continua. Se o servidor recusar o microfone,
a chamada segue só recebendo até a próxima mudança de política. A recuperação dos
transportes SFU volta ao início sempre que a chamada se restabelece.
Telas e o áudio delas nunca passam pela conexão da chamada, e áudio de outra
sessão do mesmo usuário não é reproduzido.

Ofertas do cliente completo podem conter vídeo mesmo quando o Light só quer voz.
O SDK fixado exige capacidades de vídeo não vazias durante essa negociação:
fábricas VP8 preguiçosas evitam instanciar codecs, e os transceivers de vídeo são
interrompidos antes da resposta. Os cenários de interoperabilidade conferem zero
encoders/decoders de vídeo criados; não há câmera, compartilhamento ou renderização
de vídeo neste marco.

O dispositivo de áudio sintético existe somente em `test`: fornece PCM mono a
48 kHz em blocos de 10 ms e mede a energia do áudio recebido. Não seleciona
hardware, mesmo quando o SDK solicita o dispositivo padrão. No Windows, somente
esse dispositivo de teste solicita temporariamente resolução de timer de 1 ms,
liberada ao parar seu worker; isso não altera o timer do cliente de produção.
O relógio de amostras é independente da frequência com que o sistema acorda o
worker: atrasos curtos acumulam até cinco blocos, como um buffer de dispositivo.
Atrasos maiores descartam o conteúdo antigo e retomam o relógio original, sem
acumular trabalho indefinidamente. Os diagnósticos de cadência separam espera,
processamento e blocos descartados. As esperas continuam canceláveis no teardown;
o simulador não solicita prioridade especial nem bloqueia o repouso do macOS.

O ambiente de servidor descartável usa o servidor real, limitado ao loopback,
sem divulgação na LAN ou servidores STUN externos:

```powershell
npm run test:light:server
```

## Exercitar voz e medir consumo

```powershell
npm run test:light:voice
```

Esse comando compila o núcleo/servidor e exercita PCM decodificado entre clientes
nativos e entre nativo/Chromium em P2P e SFU. Inclui três participantes, políticas
de voz, troca de sala, reconexão, expulsão, mudança de topologia, sinalização
inválida e permissão de microfone pendente/negada. Inclui também dois moves
cruzados, em salas que o Light vê e em salas que não vê (e de uma vista para uma
oculta, em que o servidor recusa a entrada que o segundo move ultrapassou), um kick que
cruza a entrada de um move, sair e voltar à mesma sala dentro de um RTT,
servidor com fórum e chamada ociosa no AFK, canal sem permissão de falar, falhas
de consumo e de produção no SFU, quedas seguidas de transporte, núcleo atrasado,
eventos sem leitor e, no Windows, o console fechado, com e sem interface, também
como o Windows 10 e o Windows Server 2022 o fecham. Esse último usa um
pseudoconsole, que nunca abre janela. Chromium pertence apenas ao cenário de
interoperabilidade; usa fontes sintéticas e dispositivos falsos.

Para exercitar **explicitamente o microfone físico** no Windows ou no Mac:

```powershell
npm run test:light:hardware
```

O cenário usa o executável de produção e um receptor sintético em loopback.
O outro participante não transmite som. Confere entrega de PCM, troca para uma
entrada listada e interrupção da captura; não salva áudio nem envia dados para um servidor externo. Exige
dispositivo disponível e permissão do sistema; não substitui avaliação auditiva
por duas pessoas, dispositivos diferentes ou redes reais.

Para uma amostra reproduzível de recursos **no Windows**:

```powershell
npm run measure:light
```

São intervalos de aproximadamente 10 segundos em idle conectado, chamada P2P,
chamada SFU, deafen e após sair. A fonte é sintética, mas AEC, ganho automático
e supressão de ruído usam a política padrão. A medição cobre a árvore de processos
do cliente nativo, excluindo o servidor e o executor. `oneCoreCpuPercent` usa
**100% = um processador lógico**; `systemCpuPercent` divide pelo total de
processadores lógicos, como o Gerenciador de Tarefas. `workingSetMiB` e
`privateMiB` são medidas distintas do Windows, não uma soma; os valores `peak*`
são os maiores entre as amostras. Não há limiar de aprovação. Memória residente
pode reter páginas do alocador mesmo após o teardown.

Para uso prolongado e ciclos repetidos de chamada, que revelam memória ou threads
que sobrevivem ao teardown:

```powershell
$env:MONKY_LIGHT_MEASURE_SECONDS = 60   # duração de cada fase, mínimo 10
$env:MONKY_LIGHT_MEASURE_CYCLES = 20    # entradas/saídas antes da última fase
npm run measure:light
```

Referência local (Windows x64, áudio sintético): 20 ciclos de chamada não deixaram
crescimento relevante após sair. No SFU, a memória privada **enquanto o Light
transmite** sobe cerca de 16 MiB nos primeiros 2 a 6 minutos e então estabiliza
(aprox. 25 MiB privados e 39 MiB residentes em uma chamada de 12 minutos); apenas
recebendo, ou em P2P, a chamada estabiliza em cerca de 1 minuto. A origem desse
buffer de envio ainda não foi identificada.

### Comparar com o Monky completo

`measure:client` apenas lê a contabilidade de um cliente já aberto (Light ou Monky
completo) e soma todos os processos da árvore: no Electron, renderer, GPU, rede e
áudio ficam em processos separados. Não inicia, encerra nem controla o aplicativo.

```powershell
npm run measure:client -- --name Monky --label completo-sfu --seconds 300 --output medições.jsonl
npm run measure:client -- --name monky-light --label light-sfu --seconds 300 --output medições.jsonl
```

`--name` escolhe o único processo de topo com esse nome; use `--pid` quando houver
mais de um. Para uma comparação válida, meça as duas edições no mesmo computador,
servidor descartável, canal, topologia, participantes, dispositivos e política de
áudio, uma de cada vez, com a outra fechada. Registre cada fase (conectado sem
chamada, chamada P2P, chamada SFU, deafen, após sair) por pelo menos 5 minutos.
O roteiro completo está em [QA.md](QA.md).

Chat, soundboard, miniapps, assistir transmissões, bandeja e hospedagem pela CLI
ficam para marcos posteriores, com recursos opcionais carregados sob demanda.

## Distribuição

`dependencies.json` fixa a combinação WebRTC M155/libmediasoupclient usada para
qualificação local, incluindo hashes dos SDKs de cada arquitetura. Antes de cada
distribuição pública, confira as correções de segurança do WebRTC e atualize o SDK.

O M155 é o mais novo que dá para usar hoje: a partir do M156 o WebRTC tem uma parte em
Rust que os SDKs prontos não incluem, e a ligação falha. O M159 também remove a thread
de trabalho separada, na qual o áudio do Light roda, e que o M155 já marca como obsoleta.

O `libmediasoupclient` 3.5.0 foi feito para o WebRTC M140. O CMake compila uma cópia
corrigida, conferindo os hashes de cada arquivo antes e depois, sem modificar o
checkout baixado:

- Seções SDP sem codecs podem omitir `rtcpFb` e `ext`. Consultas const a essas chaves
  ausentes causavam comportamento indefinido; agora contam como listas vazias.
  `sdk_check.cpp` cobre o caso.
- O WebRTC passou a dar a um microfone novo as extensões do primeiro da conexão.
  Silenciar fecha esse primeiro, e a biblioteca as apagava: depois de voltar, a fala
  deixava de aparecer para os outros. Elas agora são mantidas, e o teste de fala pelo
  SFU cobre o caso.
- O WebRTC removeu o aviso de candidatos ICE retirados, que a biblioteca só anotava no
  log.
- A fábrica de conexões interna da biblioteca, que o Light nunca usa, deixa de pedir
  `FieldTrials`, cuja implementação o SDK omite.

O destino é um artefato separado na mesma release do Monky, usando a versão
calculada pelo pipeline existente. Identificação da aplicação, perfil,
instalação e atualização do Light permanecem separados do cliente completo.
Por enquanto só as betas o publicam, e só para Windows (veja *Instalador do Windows*).
Certificado do Windows, atualização automática, política de manutenção do SDK e
qualificação macOS são pendências anteriores à versão estável.
