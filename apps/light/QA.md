# Monky Light: roteiro de QA manual

[English](QA.en.md)

Este roteiro cobre o que os testes automatizados não substituem: pessoas ouvindo,
dispositivos físicos, redes reais e comparação de consumo com o Monky completo.
Registre os resultados na issue de continuidade do Light, separando **construção**,
**áudio sintético**, **hardware real** e **uso humano**.

## Regras de segurança

- Use sempre um **servidor descartável da mesma branch** e protocolo; nunca o
  servidor de produção para contornar incompatibilidade.
- Cada participante usa um perfil exclusivo: `--profile` absoluto para o Light e
  `--user-data-dir` para o cliente de desenvolvimento. Nunca aponte para os perfis
  do Monky instalado.
- Não feche a versão instalada para testar; encerre apenas processos iniciados
  pelo próprio teste.

## Preparação

1. `npm ci`, `npm run build:light` e `npm run build --workspace=apps/server`. Em vez
   de compilar o Light, dá para baixar o do CI (README, *Testar sem compilar*).
2. Inicie o servidor descartável com `MONKY_HOME` e porta próprios.
3. Anote em cada rodada: commit, sistema operacional e versão, CPU, dispositivos
   de áudio, rede (LAN, internet, NAT) e topologia (P2P ou SFU).

## 1. Chamada audível entre pessoas

Participantes: pelo menos uma pessoa no Light e uma no Monky completo; repita com
três ou mais pessoas. Execute tudo em **P2P e em SFU**.

| # | Passo | Esperado | P2P | SFU |
|---|---|---|---|---|
| 1.1 | Light e Monky completo entram no mesmo canal | Os dois se ouvem com clareza, sem eco perceptível | | |
| 1.2 | Terceiro participante entra | Todos ouvem todos | | |
| 1.3 | Light usa `mute` e depois desfaz | Os outros deixam de ouvir e voltam a ouvir; o Light continua ouvindo | | |
| 1.4 | Light usa `deafen` e depois desfaz | O Light para de ouvir e de transmitir; volta ao desfazer | | |
| 1.5 | Moderador aplica mute e deafen de servidor no Light | O Light respeita a restrição mesmo tentando desfazer localmente | | |
| 1.6 | Light troca de sala | Sai da sala anterior (nenhum participante fantasma) e ouve a nova | | |
| 1.7 | `reconnect` no Light durante a chamada | Volta à mesma sala e o áudio retorna | | |
| 1.8 | Moderador expulsa o Light da chamada | O Light sai e não reentra sozinho após `reconnect` | | |
| 1.9 | Administrador troca P2P ↔ SFU com a chamada ativa | A chamada continua nos dois sentidos, preservando moderação | | |
| 1.10 | Chamada de pelo menos 30 minutos | Sem cortes, atraso crescente ou robotização | | |
| 1.11 | Moderador move o Light duas vezes seguidas, para salas que ele vê; repetir com salas que ele não vê | Nos dois casos, o Light termina na última sala, ouvindo e sendo ouvido | | |
| 1.12 | Administrador nega `Falar` a todos no canal da chamada, depois libera | O Light continua na chamada ouvindo, sem transmitir (o Monky completo não o ouve); ao liberar, volta a transmitir | | |

## 2. Dispositivos físicos

| # | Passo | Esperado | Resultado |
|---|---|---|---|
| 2.1 | `npm run test:light:hardware` | Passa com o microfone físico | |
| 2.2 | Headset USB ou Bluetooth como entrada e saída | Áudio sai e entra pelo headset | |
| 2.3 | Alterar o dispositivo padrão do sistema durante a chamada | Comportamento documentado no README; a chamada não cai | |
| 2.4 | Desconectar e reconectar o headset durante a chamada | A chamada não cai; o áudio volta ao reconectar | |
| 2.5 | Microfone bloqueado nas configurações de privacidade | Erro explícito; o Light continua recebendo áudio | |

## 3. Redes reais

| # | Cenário | Esperado | P2P | SFU |
|---|---|---|---|---|
| 3.1 | Mesma LAN | Áudio nos dois sentidos | | |
| 3.2 | Participantes em redes diferentes pela internet | Áudio nos dois sentidos | | |
| 3.3 | Um participante atrás de NAT restritivo (ex.: 4G) | Conecta via TURN quando necessário | | |
| 3.4 | TURN forçado (candidatos host/srflx bloqueados) | Conecta apenas por relay | | |
| 3.5 | Perda de pacotes de 5% e 15% e latência de 150 ms (ex.: clumsy no Windows) | Áudio inteligível; recupera quando a rede normaliza | | |
| 3.6 | Queda de rede de 10 s e 60 s | Reconecta e retorna à sala sem intervenção | | |

## 4. Consumo: Light × Monky completo

Mesmo computador, servidor, canal, topologia, participantes, dispositivos e
política de áudio. Meça **uma edição por vez**, com a outra fechada, cada fase por
pelo menos 5 minutos, com a janela do Monky completo minimizada e depois visível.

```powershell
npm run measure:client -- --name monky-light --label light-sfu --seconds 300 --output medições.jsonl
npm run measure:client -- --name Monky --label completo-sfu --seconds 300 --output medições.jsonl
```

| Fase | Light CPU (1 núcleo) | Light RAM (MiB) | Completo CPU (1 núcleo) | Completo RAM (MiB) |
|---|---|---|---|---|
| Conectado sem chamada | | | | |
| Chamada P2P (2 pessoas) | | | | |
| Chamada SFU (3 pessoas) | | | | |
| Deafen | | | | |
| Após sair da chamada | | | | |

Registre também `peakIntervalOneCoreCpuPercent`, `peakWorkingSetMiB`, número de
processos e, para uso prolongado, `npm run measure:light` com
`MONKY_LIGHT_MEASURE_SECONDS=60` e `MONKY_LIGHT_MEASURE_CYCLES=20`.

## 5. macOS (hardware real)

Execute em Intel e Apple Silicon e, se possível, no macOS 12.

| # | Passo | Esperado | Intel | Apple Silicon |
|---|---|---|---|---|
| 5.1 | `npm run build:light` e os cenários `test:light:*` | Passam | | |
| 5.2 | Permissão de microfone concedida, negada e pendente | Pedido só ao transmitir; recusa mantém mute e recepção | | |
| 5.3 | Entrar já mutado | Nenhum pedido de permissão até desmutar | | |
| 5.4 | Keychain bloqueado | Erro explícito, sem gerar outra identidade | | |
| 5.5 | Reabrir o mesmo perfil | Mesma identidade (mesmo usuário no servidor) | | |
| 5.6 | Recompilar e reabrir o mesmo perfil | Identidade preservada ou recuperação explícita | | |
| 5.7 | Conexão `ws://` na LAN e `wss://` com certificado válido | Conectam | | |
| 5.8 | `wss://` com certificado não confiável | Recusada | | |
| 5.9 | Chamada audível com o Monky completo (seção 1) | Igual ao Windows | | |
| 5.10 | Bandeja com `--tray` (seção 6) | Igual ao Windows | | |

## 6. Interface de bandeja

Execute com `--tray` além das opções normais. O controle por stdin continua
valendo, então o terminal serve para conferir o que cada clique fez.

```powershell
& .\apps\light\build\windows-x64\bin\monky-light.exe --tray `
  --profile "$env:LOCALAPPDATA\Monky-Light-qa" `
  --server ws://127.0.0.1:8080 --nickname QA
```

| # | Passo | Esperado | Windows | macOS |
|---|---|---|---|---|
| 6.1 | Iniciar com `--tray` | O ícone aparece e a dica traz o nome do servidor e o estado | | |
| 6.2 | Abrir o menu | Canais de voz, mute/deafen, dispositivos, reconectar e sair | | |
| 6.3 | Entrar num canal pelo menu | Entra na chamada, o canal fica marcado e o ícone fica verde | | |
| 6.4 | Falar com alguém no Monky completo | Áudio nos dois sentidos, como na seção 1 | | |
| 6.5 | Mute e deafen pelo menu | Ficam marcados, o ícone fica vermelho com a barra e o terminal mostra `command-accepted` | | |
| 6.6 | Moderador aplica mute de servidor | O item fica marcado e desabilitado, com a nota de que foi o servidor | | |
| 6.7 | Trocar entrada e saída pelo submenu de dispositivos | O áudio muda de dispositivo sem cair a chamada | | |
| 6.8 | Escolher `Padrão do sistema` | Volta ao dispositivo padrão e `devices` no terminal mostra `null` | | |
| 6.9 | Desconectar o dispositivo escolhido e reabrir o menu | Ele aparece como indisponível e a preferência continua marcada | | |
| 6.10 | Reconectar o dispositivo e reabrir o menu | A marca de indisponível desaparece e o áudio volta a ele | | |
| 6.11 | Criar, renomear e apagar um canal de voz no servidor | O menu reflete a mudança na abertura seguinte, sem reiniciar o Light | | |
| 6.12 | Apagar o canal em que o Light está | Sai da chamada, o ícone volta ao estado conectado e o canal desaparece | | |
| 6.13 | Parar o servidor | O ícone indica reconexão e o erro aparece (balão no Windows, primeira linha do menu no macOS) | | |
| 6.14 | `Sair do Monky Light` | O ícone desaparece, o processo encerra com `stopped` e não sobra processo | | |
| 6.15 | `quit` pelo stdin com o menu fechado | Mesmo encerramento, sem ícone fantasma na área de notificação | | |
| 6.16 | Reiniciar o Explorer (só Windows) | O ícone volta sozinho, sem reiniciar o Light | | |
| 6.17 | Sistema em português e em inglês | Menu e dica no idioma do sistema | | |
| 6.18 | Leitor de tela (Narrador, VoiceOver) sobre o ícone | Lê o estado atual, não apenas "ícone" | | |
| 6.19 | Medir a mesma fase com `--tray` e sem | A bandeja não muda o consumo em repouso de forma perceptível | | |
| 6.20 | Canal sem `Falar` | O mute fica marcado e desabilitado, com a nota de que falta permissão para falar | | |
| 6.21 | Fechar a janela do console durante uma chamada (só Windows) | Os outros veem o Light sair na hora (logout), o ícone desaparece e não sobra processo | | |
| 6.22 | Iniciar com `--ptt-key F13` (ou `Mouse4`) e ligar `Apertar para falar` | O item fica marcado e mostra a tecla; fora de chamada nada é observado | | |
| 6.23 | Em chamada, segurar e soltar a tecla com outro aplicativo em primeiro plano | Os outros só ouvem enquanto a tecla está segurada, e o início da fala não é cortado; a tecla continua chegando ao outro aplicativo | | |
| 6.24 | Segurar a tecla por vários segundos | Um único `ptt` `active:true` no terminal, sem repetição | | |
| 6.25 | Segurar a tecla e desligar `Apertar para falar` pelo menu | Volta a transmitir sempre, sem `command-error` | | |
| 6.26 | Sem autorização de Acessibilidade (só macOS) | O sistema pede a autorização uma vez e o aviso aparece no menu; após autorizar e reabrir o menu, a tecla funciona | | |
| 6.27 | Falar com o modo de atividade de voz | O ícone fica verde claro enquanto você fala e volta ao verde ao parar | | |
| 6.28 | Abrir `Na chamada` enquanto alguém fala | A pessoa aparece com `(falando)`; você não aparece na lista | | |
| 6.29 | Escolher 0%, 200% e 100% para um participante | Some, fica mais alto, volta ao normal; os outros não percebem diferença | | |
| 6.30 | Reiniciar o Light e reabrir `Na chamada` | O volume escolhido continua marcado e aplicado | | |
| 6.31 | Com `MONKY_LIGHT_PROFILE` numa pasta descartável, abrir o executável com duplo clique | O console some na hora, a janela `Conectar a um servidor` aparece e nenhum terminal fica aberto | | |
| 6.32 | Colar um link de convite, escolher o apelido e conectar | Entra no servidor; `monky-light-settings.json` tem só `server` (`ws(s)://`) e `nickname`, sem senha | | |
| 6.33 | Fechar e abrir de novo | Conecta direto ao mesmo servidor, sem janela | | |
| 6.34 | Endereço inválido, apelido vazio ou com mais de 32 caracteres | A janela continua aberta, explica o motivo e foca o campo a corrigir | | |
| 6.35 | Servidor com senha, sem senha ou com a errada | A janela reabre no campo da senha com a explicação, mantendo servidor e apelido | | |
| 6.36 | Apelido já usado por outra pessoa no servidor | A janela reabre no campo do apelido com a explicação | | |
| 6.37 | `Trocar de servidor…` na bandeja | O Light sai do servidor atual, o ícone some e a janela reabre preenchida com o servidor atual, sem senha | | |
| 6.38 | Abrir uma segunda cópia com o mesmo perfil | Aviso de perfil indisponível; a primeira cópia continua conectada | | |
| 6.39 | Cancelar a janela | O Light encerra sem conectar e sem deixar processo | | |
| 6.40 | Ligar `Iniciar com o sistema`, sair da sessão do sistema e entrar de novo | O Light abre sozinho, só com a bandeja, e conecta ao último servidor; desligar remove o registro e ele não abre mais | | |
| 6.41 | `Chat de texto…` na bandeja | Abre ou traz para a frente a janela principal, com o cursor no campo da mensagem e as mensagens recentes do primeiro canal de texto, da mais antiga para a mais nova | | |
| 6.42 | Alguém manda uma mensagem no canal aberto | Aparece no fim da conversa na hora, sem a conversa piscar ou voltar ao topo | | |
| 6.43 | Escrever e apertar Enter | A mensagem aparece para quem está no app completo e na própria janela; o campo esvazia | | |
| 6.44 | `Carregar mensagens antigas` até o começo do canal | Cada clique traz as anteriores sem repetir; no começo o botão fica desabilitado | | |
| 6.45 | Trocar de canal na lista | A conversa troca, sem misturar mensagens dos dois canais | | |
| 6.46 | Mensagem editada ou apagada no app completo | A linha muda para `(editada)` ou `(mensagem apagada)` | | |
| 6.47 | Texto acima do limite do servidor ou canal sem permissão de escrita | O motivo aparece embaixo do chat, sem balão | | |
| 6.48 | Fechar a janela e medir em repouso | Volta ao consumo de antes de abrir o chat; mensagens novas não acordam o Light | | |
| 6.49 | `Configurações…` na bandeja, com o servidor no ar e fora do ar | Abre o painel com o idioma, os dispositivos, o modo e a tecla salvos; abrir de novo traz a mesma janela para a frente | | |
| 6.50 | Trocar o idioma com o chat aberto e um texto digitado | Painel, menu, dica do ícone e chat mudam na hora, e o texto digitado continua; ao reabrir o Light, o idioma continua | | |
| 6.51 | Escolher outra entrada e outra saída no painel | A bandeja marca os mesmos dispositivos na hora; em chamada, o áudio muda sem sair dela | | |
| 6.52 | `Alterar tecla…` e apertar F13, depois `Mouse4`, depois Control direito | O painel e a bandeja mostram a tecla escolhida, e ela transmite em chamada | | |
| 6.53 | `Alterar tecla…` e apertar Caps Lock, depois Esc; repetir e trocar de janela | Caps Lock é recusada com explicação; Esc e a troca de janela cancelam e mantêm a tecla anterior | | |
| 6.54 | `Remover tecla` | O painel mostra `nenhuma` e a bandeja indica onde escolher | | |
| 6.55 | Ligar `Iniciar com o sistema` no painel; repetir com `MONKY_LIGHT_PROFILE` | Liga e desliga junto com a bandeja; com perfil de teste, o switch fica desativado e explica o motivo | | |
| 6.56 | Usar o painel só com Tab, setas, Espaço e Esc, e com leitor de tela e alto contraste | Tudo é alcançável, o foco é visível, os switches anunciam ligado ou desligado e Esc fecha | | |
| 6.57 | No Windows, clicar e arrastar no console clássico durante uma chamada, e esperar 60 s | Nada é selecionado e o Light continua conectado; ao sair, o terminal volta a selecionar como antes | | |
| 6.58 | No Windows, abrir as janelas de conexão, principal e de configurações com escala de 100% e de 150% | Visual atual do sistema, texto nítido, nada cortado, e a dica `Mensagem` aparece no campo vazio do chat | | |
| 6.59 | No Windows, ver o Light no Explorer, na barra de tarefas com a janela principal aberta, no Gerenciador de Tarefas e no mixer de volume, ao lado do Monky | Ícone do macaco sobre o disco âmbar e nome `Monky Light`, fáceis de distinguir do Monky | | |
| 6.60 | No Windows 11 24H2 ou mais novo, abrir com duplo clique; depois abrir por um terminal com `--help` | Nenhum console aparece no duplo clique; no terminal, a ajuda aparece nele | | |
| 6.61 | Abrir o Light com duplo clique e conectar, com gente em dois canais | A janela principal mostra o servidor, os canais e quem está em cada um, sem entrar em nenhum | | |
| 6.62 | Entrar num canal por duplo clique, por Enter, por `Entrar` e pelo botão direito; depois sair | Entra e sai; o canal atual fica em negrito e `Entrar` só fica ativo em outro canal | | |
| 6.63 | Com outra pessoa na chamada, falar dos dois lados, mudar o volume dela pelo botão direito e usar os switches de mute e deafen | A árvore mostra na hora quem fala, o volume e quem está mudo, sem piscar; switches, menu e ícone concordam | | |
| 6.64 | Fechar a janela, clicar no ícone e, no Windows, usar o botão direito | O Light continua na chamada; o clique reabre a janela no Windows e o menu no macOS, que tem `Abrir o Monky Light`; o botão direito abre o menu | | |
| 6.65 | Ligar `Iniciar com o sistema` e entrar de novo no sistema | Só o ícone aparece, sem janela; se o servidor recusar o login, a janela de conexão aparece | | |
| 6.66 | Usar a janela principal só pelo teclado e com leitor de tela, a 150% de escala | Árvore, chat, botões e switches são alcançáveis e anunciados, e nada fica cortado | | |
| 6.67 | Pelo app completo, entrar, mudar de canal, ficar mudo, ser movido e sair, com o Light fora da chamada e com uma linha escolhida na árvore | A árvore acompanha, sem duplicar ninguém nem perder a linha escolhida ou a rolagem | | |
| 6.68 | Botão direito em alguém de outro canal | O volume aparece desativado e explica que é preciso entrar no canal da pessoa | | |
| 6.69 | Derrubar a rede, mandar mensagens pelo app completo e voltar | Na queda, os canais ficam sem pessoas; na volta, as pessoas e as mensagens perdidas aparecem | | |
| 6.70 | Aumentar, diminuir e maximizar a janela | A árvore e o chat dividem o espaço e nada se sobrepõe | | |
| 6.71 | Na chamada, ficar calado 10 s num ambiente com ventilador ou chiado, depois falar baixo e falar normal | Ninguém fica aceso enquanto está calado; a voz baixa e a normal acendem na hora e apagam em meio segundo | | |
| 6.72 | Abrir o `Monky-Light-...-setup.exe` com o Monky completo instalado | Instala sem pedir administrador e oferece abrir; o Menu Iniciar tem os dois programas, e o Monky completo continua igual | | |
| 6.73 | Com o Light aberto, abrir o instalador de novo | Avisa para encerrar pelo ícone; depois de encerrar e tentar de novo, atualiza e mantém servidor e configurações | | |
| 6.74 | Desinstalar pelas Configurações do Windows e instalar outra vez | O Light some do Menu Iniciar e do início com o sistema; ao instalar de novo, a identidade e as configurações continuam | | |
| 6.75 | Depois de publicar uma beta, baixar o `Monky-Light-...-setup.exe` da release e conferir o site | O instalador traz a versão da beta e atualiza o Light já instalado; a página de download continua oferecendo o instalador do Monky completo | | |
| 6.76 | No Windows, com uma beta do Light instalada, publicar outra mais nova e abrir o Light | Um balão avisa uma vez; `Baixar a versão …` aparece na janela e no menu do ícone, e o navegador baixa o instalador dessa versão | | |
| 6.77 | No Windows, abrir o Light instalado sem internet e encerrar logo em seguida | Nenhum aviso de erro sobre versões, e ele encerra na hora | | |
