---
description: "Entre em um servidor do Monky por link de convite, pela rede local, por um servidor salvo ou digitando endereço e porta."
---

# Entrar Em Um Servidor

## Entrada como convidado

Na tela inicial de identidade, **Entrar como convidado** pede apenas o nome,
no aplicativo e na web. O Monky gera uma chave temporária e prova sua posse
com a mesma autenticação criptográfica das identidades permanentes. A chave
não é salva nem exportada; fechar ou recarregar o aplicativo encerra essa
identidade. Amigos e DMs desse modo também ficam somente na sessão atual.

O convidado participa com as permissões normais enquanto estiver conectado.
Quando seu último dispositivo sai de um servidor, a membresia e seus acessos
são removidos imediatamente. Mensagens já publicadas conservam a autoria no
histórico. Uma queda de conexão também encerra a membresia; a mesma sessão do
aplicativo pode entrar novamente, sujeita aos limites atuais do servidor.

Hospedagem e propriedade exigem uma identidade permanente. Convidados não
assumem servidores sem dono e não podem hospedá-los. Para guardar uma
identidade, crie ou importe uma permanente. Servidores antigos sem suporte
a convidados recusam a entrada, em vez de cadastrar um membro permanente.

## Entrar no servidor

Na Home, clique no botão **+** no trilho de servidores e escolha
**Entrar em um servidor**. O modal reúne quatro caminhos.

<AppScreenshot src="/screenshots/inicio-pt.png" alt="Janela Adicionar servidor aberta sobre a Home, com campo de convite, busca na rede local, endereço, porta e senha." caption="Use o botão + do trilho para entrar em um servidor. O endereço e a porta precisam apontar para o processo que hospeda o servidor." />

## Convite por link

Cole o link em **Entrar por convite** e clique em **Revisar convite**, ou abra
o link HTTPS recebido no navegador. A página oficial tenta abrir o aplicativo
instalado usando `monky://` e oferece botões para abrir, copiar ou baixar o Monky.
O navegador pode pedir sua confirmação. Em execução de desenvolvimento ou
portátil, cole o link no aplicativo; o teste local não registra um protocolo
global no seu sistema.

O link leva o nome do servidor, no formato
`https://monkyweb.vercel.app/convite/Nome-do-servidor#~...` (ou `/invite/`
quando o aplicativo está em inglês), e abre a página de convite; a abertura
direta usa `monky://#~...`. O trecho após `#~` contém os dados completos em formato
binário, com compressão sem perda quando ela reduzir o tamanho. Não há
encurtador, código cadastrado ou serviço central para resolver o convite:
o aplicativo lê o próprio link, mesmo sem carregar o site. Links gerados antes,
que começam com `https://monkyorg.github.io/Monky/`, continuam funcionando. Versões anteriores do aplicativo não reconhecem o
formato novo ao colar o link; nelas, abra o convite pelo navegador ou atualize
o Monky.

Ao compartilhar o link no WhatsApp, Discord ou Telegram, a prévia mostra o nome
do servidor e uma mensagem de convite. Só o nome fica à vista: esses aplicativos
não recebem o trecho após `#`, onde estão o endereço e a senha. O nome vale como
estava quando o link foi copiado. Já no chat do Monky, em canais e mensagens diretas, o próprio aplicativo lê o link e mostra um
card com o nome e o endereço do servidor e o botão **Entrar**. O botão e o
próprio link abrem a mesma confirmação abaixo, sem passar pelo navegador.

Confira o nome e o endereço no modal e clique em **Entrar**. O Monky usa
automaticamente o nome da identidade atual, sem pedir que você o redigite.
O campo de apelido só aparece se a identidade ou seu nome ainda não estiver
configurado. Um link recebido nunca conecta por conta própria nem encerra suas
outras sessões ou a chamada atual. Se você já estiver conectado ao servidor,
a sessão é reaproveitada sem substituir as credenciais salvas.

Para gerar um link, abra **Convidar Amigos** no servidor e clique em **Copiar convite**.
Quando o servidor tem senha e o seu aplicativo a conhece, ela **já vai no convite**.
Para mandar o link sem ela, desligue **Já deixar a senha no convite**. Se o
aplicativo não tiver a senha, o link funciona do mesmo jeito, e quem entra a digita.
Com a senha incluída, não é necessário receber endereço, porta ou senha
separadamente: basta o convite e a confirmação no aplicativo.

O convite pode levar vários endereços do mesmo servidor: o da rede da casa, o da
VPN e o da internet. Ao clicar em **Entrar**, o Monky testa todos e usa um que
prove ser aquele servidor, antes de mandar a senha. Só esse endereço fica salvo;
se mais tarde ele deixar de servir (por exemplo, você entrou em casa e agora está
na rua), abra o convite de novo. Quem recebe o link consegue ver os endereços que
estão nele, e **Opções avançadas** permite escolher quais mandar. Versões
anteriores do Monky abrem o mesmo link, mas usam só o endereço principal.

Para levar alguém direto a um canal, clique com o botão direito no canal e
escolha **Copiar link do canal**. Esse link nunca leva a senha. Para quem já
tem o servidor salvo no Monky, ele funciona como clicar no ícone do servidor no
trilho: abre o servidor, sem a confirmação, e vai direto ao canal. Quem ainda
não tem o servidor passa pela confirmação acima e chega ao canal depois de
entrar. Um canal de voz abre a sala sem entrar na chamada. Se o canal tiver
sido apagado ou se a pessoa não tiver acesso a ele, o Monky avisa e fica no
servidor, sem revelar qual é o caso. Versões anteriores do Monky abrem só o
servidor.

Os dados ficam no fragmento após `#`, não em uma consulta ao site. Isso é
codificação, não criptografia: qualquer pessoa com um convite que inclua
senha poderá usá-la. O certificado HTTPS é o do site oficial; não é preciso
instalar um certificado no servidor para compartilhar o link. O convite
não altera o transporte do servidor nem libera portas, VPN ou firewall.

## Servidores na Rede

Clique em **Buscar**. O app escuta por cerca de 5 segundos os servidores Monky na rede local e lista nome, IP e versão. Clique em **Entrar**.

## Servidores salvos no trilho

Todo servidor em que você entra fica salvo no trilho da esquerda. A bolinha
indica **online** ou **offline**; clicar no ícone abre a sessão. Clique com o
botão direito para editar endereço, porta ou senha, remover da lista, marcar
como favorito ou definir **Entrar ao abrir o Monky**.

## Entrada manual

Preencha **IP / Host do Servidor**, **Porta** (normalmente `3000`) e **Senha do
Servidor** se existir. O Monky usa o nickname global salvo em **Meu Perfil**.
Depois clique em **Entrar**. Para um servidor atrás de proxy reverso com TLS,
digite o host com `wss://` na frente e a porta do proxy, normalmente `443`; sem
o esquema, a conexão é sem TLS. Veja
[Atrás de um proxy reverso](/hospedar-em-vps#atras-de-um-proxy-reverso).

## Vários servidores ao mesmo tempo

Depois de entrar, a coluna de ícones à esquerda lista seus servidores. Clicar em um deles leva você para lá **sem desconectar do anterior**: a conexão antiga continua viva em segundo plano.

Na prática, isso significa que:

- **Sua chamada de voz não cai quando você troca de servidor.** Enquanto ela estiver rolando em outro servidor, o ícone dele na coluna da esquerda ganha uma marca verde de áudio.
- **Mensagens que chegam num servidor em segundo plano são recebidas normalmente** e marcam o ícone dele com um ponto. O app não toca som nesse caso — o alerta seria de uma conversa que você não está vendo.
- **Voltar para um servidor já conectado é instantâneo**, sem nova autenticação nem tela de carregamento.

Você fala em um servidor por vez, porque o microfone é um só: ao entrar em um canal de voz de outro servidor, a chamada **muda de lugar** e você sai automaticamente do canal anterior. O chat de texto, esse sim, continua ativo em todos ao mesmo tempo.

O botão **Início** (a casinha, no topo da coluna) volta à Home sem
desconectar servidores nem encerrar a chamada. O trilho permite
reabrir uma conexão, e os controles inferiores continuam disponíveis.
O botão **Desconectar** da barra inferior sai somente do servidor indicado
no botão, após confirmação. Em seguida, o Monky abre o próximo servidor
conectado; se não houver nenhum, mostra a Home.

## Vários dispositivos ao mesmo tempo

Em **Configurações → Meu Perfil**, selecione a subseção **Dispositivos
conectados** no menu lateral. A lista aparece no próprio painel de
configurações, disponível para identidades permanentes, não para convidados
ou perfis sem identidade. Nela, consulte as
sessões online da sua própria identidade, agrupadas pelo identificador do
dispositivo. A lista alcança apenas os servidores atualmente conectados
neste Monky que oferecem esse recurso; não há serviço central ou histórico
de dispositivos offline.

**Desconectar dispositivo** pede confirmação dentro do card, sem abrir outro
modal, e encerra suas sessões alcançadas nesses
servidores em comum. Não fecha o aplicativo remoto, não apaga a identidade e
não impede uma nova conexão. Uma falha parcial é avisada e a lista pode ser
atualizada. Dispositivos sem servidor em comum não podem ser vistos ou
desconectados por esta tela.

Você pode entrar no mesmo servidor a partir de mais de um dispositivo usando a mesma identidade — por exemplo, o desktop, o notebook e o celular. Cada dispositivo aparece como uma entrada própria na lista de voz, com um sufixo `(2)`, `(3)` para diferenciar, mas continua sendo uma única pessoa na lista de membros e ocupa apenas uma vaga do servidor.

Alguns detalhes que valem saber:

- O áudio entre os **seus próprios** dispositivos é descartado automaticamente, para não causar microfonia. Câmera e compartilhamento de tela continuam funcionando normalmente entre eles.
- Mute pessoal e volume individual são controles do dispositivo. Um bloqueio administrativo de microfone/áudio vale para sua identidade naquele servidor, incluindo os demais dispositivos; expulsar do servidor desconecta todos eles.
- O limite é de **3 dispositivos simultâneos** por pessoa.

Se algo falhar, veja [Solução de Problemas](/solucao-de-problemas).
