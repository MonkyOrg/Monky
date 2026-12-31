---
description: "Chat, voz, vídeo, compartilhamento de tela, soundboard, servidores próprios e bots: tudo o que o Monky oferece."
---

# O que o Monky oferece

Monky é um aplicativo de comunicação com servidores que você pode hospedar.
Os guias de uso e as capturas deste site descrevem o cliente desktop para
Windows e macOS. O app para Android e iPhone segue o layout da versão web no
celular, e o que depende do computador aparece nele desativado, com o motivo.
A [versão web](https://monkyweb.vercel.app/) abre no navegador, sem instalar
nada, e entra em servidores com conexão segura (`wss://`).
Não é preciso programar ou instalar um bot para conversar.

## Conversas e mídia

- **Chat:** histórico no servidor, respostas, menções, reações, código, anexos,
  emojis e figurinhas de uma pasta local.
- **Voz:** WebRTC em P2P ou SFU, detecção de fala, PTT, mute/deafen e volume
  individual por participante/dispositivo.
- **Áudio local:** RNNoise, Speex, GTCRN ou WebRTC para supressão de ruído,
  teste do microfone e saídas por categoria.
- **Vídeo:** câmera, efeitos de fundo e compartilhamento de tela/janela;
  imagem e som do compartilhamento só são recebidos quando você escolhe
  assistir. O áudio disponível depende da plataforma e da fonte.
- **Várias telas:** cada pessoa pode compartilhar até 8 telas ao mesmo tempo.
- **Jogos:** no Windows, mostre o jogo aberto, da Steam, de outras lojas ou
  adicionado por você, e transmita só a janela
  dele com um clique; quem está na chamada pode pedir para ver a partida.
- **Chamar a atenção:** toque um som no Monky de quem está mutado na sua
  chamada, mesmo com o áudio dela desligado.
- **Chamar para o canal de voz:** convide quem está online fora da chamada para
  entrar no canal em que você está.
- **Tempo da chamada:** um relógio ao lado do canal mostra há quanto tempo a
  chamada está no ar.
- **Soundboard:** biblioteca local, favoritos, busca, atalhos e permissões
  controladas pelo servidor.
- **Discord no Monky:** no app de computador, abra o Discord em uma aba do
  próprio Monky.

Veja [Conversas, voz e mídia](/usando-o-app) e
[Configurações](/configuracoes). Os perfis vão de Leve (360p30) a Extremo (4K120)
e, com o Personalizado, ajustam a transmissão; não garantem uma taxa
de quadros em qualquer hardware.

## Servidores e comunidade

Conecte vários servidores ao mesmo tempo e troque a conversa visualizada
sem derrubar uma chamada em outro servidor. Há descoberta na rede local,
servidores salvos e favoritos.

Quem administra pode criar canais públicos/privados, configurar cargos,
moderar membros, controlar recursos e consultar métricas e logs protegidos.
O limite de membros considera cadastros, não apenas pessoas online. Tamanho das
mensagens, tamanho dos anexos e espaço total também são escolhidos por quem
administra.

Nas listas, detalhes e prévias de eventos, links HTTP/HTTPS na localização
abrem no navegador; locais presenciais continuam como texto. Ao ativar
**Mostrar eventos encerrados**, clientes e servidores atualizados carregam
o histórico em páginas de 20 conforme você rola, com skeletons durante a
busca e **Carregar mais** disponível pelo teclado. Servidores antigos mantêm
a lista anterior, limitada a 200 eventos.

Comece por [Criar pelo aplicativo](/criar-seu-servidor). Para operação contínua,
use o [CLI](/cli) e o [guia de VPS](/hospedar-em-vps).

## Bots e miniapps

Bots podem oferecer comandos, formulários privados, votações, prévias de
áudio, downloads autorizados, publicação de áudio e miniapps compartilhados.
Capacidades são aprovadas no servidor; tarefas no seu computador têm um
consentimento separado.

| Quero… | Guia |
| --- | --- |
| Adicionar ou usar um bot existente | [Usar bots](/bots) |
| Programar meu primeiro comando | [Seu primeiro bot](/bots-desenvolvimento) |
| Consultar propriedades, métodos e eventos | [Referência do SDK](/bots-api) |

## Onde os dados passam

| Recurso | Caminho |
| --- | --- |
| Identidade e preferências pessoais | Perfil local; exportação protegida quando solicitada |
| Chat, cargos, canais e anexos | Servidor escolhido pelo grupo |
| Mídia P2P | Caminho direto entre participantes quando possível; TURN pode repassá-la |
| Mídia SFU | Passa pelo servidor, que encaminha aos participantes |
| Ferramentas locais de bots | Cliente de quem consentiu; só operações implementadas pelo Monky |

Hospedagem própria não significa anonimato nem criptografia ponta a ponta
de todo conteúdo. Confira a [arquitetura](/arquitetura), quem administra sua
hospedagem e as permissões antes de compartilhar informações sensíveis.
