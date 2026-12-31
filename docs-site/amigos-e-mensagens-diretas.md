---
description: "Adicione amigos e troque mensagens diretas criptografadas de ponta a ponta, sem um servidor central guardando as conversas."
---

# Amigos e mensagens diretas

Amizades e mensagens diretas (DMs) ficam na **Home**. O Monky não tem um
servidor central: cada pessoa guarda sua própria cópia das conversas, e os
servidores em que vocês dois estão funcionam apenas como meio de transporte.

## Adicionar um amigo

1. Entre em um servidor em que a outra pessoa também esteja.
2. Clique com o botão direito no nome dela (lista de membros, chat ou canal de
   voz).
3. Escolha **Adicionar amigo**.

O pedido aparece em **Amigos → Pendente** para os dois. Quem recebe vê
**Aceitar** e **Recusar**; quem enviou pode **Cancelar** enquanto o pedido não
for aceito. Recusar é silencioso: o pedido some só para quem recusou.

Se a outra pessoa não estiver online, o pedido fica guardado no seu computador
e é entregue quando vocês se encontrarem em um servidor em comum.

## Abas da página Amigos

| Aba | O que mostra |
| --- | --- |
| Disponível | Amigos online em algum servidor que você também está conectado |
| Todos | Toda a sua lista de amigos |
| Pendente | Pedidos enviados e recebidos |
| Bloqueados | Pessoas bloqueadas (aparece quando houver alguma) |

Clique em um amigo para abrir a conversa. O botão **⋮** e o clique com o
botão direito oferecem **Enviar mensagem**, **Desfazer amizade** e
**Bloquear**.

Abaixo do nome de um amigo online aparece onde ele está: o canal de voz e o
servidor, ou só o servidor quando ele não está em uma chamada. O Monky mostra
apenas o que você já veria entrando lá: servidores em que vocês dois estão
conectados e canais que os seus cargos permitem ver. Se ele estiver em um canal
que você não vê, aparece só o servidor. O botão direito também oferece **Ir para**
o servidor em que ele está.

## Conversar

A conversa abre no centro da Home, e a lista **Mensagens diretas** à esquerda
mostra a última mensagem, o contador de não lidas e se a pessoa está online.
O **X** de uma conversa só a tira da lista; ela volta quando chegar uma nova
mensagem.

Nas DMs você pode usar formatação, emojis, respostas, edição, exclusão,
reações e anexos. O campo de mensagem é o mesmo dos canais de texto, com a barra
de **Opções de formatação**, o botão direito com **Recortar**, **Copiar**,
**Colar**, **Colar como texto sem formatação** e **Selecionar tudo**, e o
contador de caracteres. Uma DM aceita até **4.000 caracteres**; colar um texto
maior mostra esse limite em vez de não fazer nada. O botão direito numa mensagem
oferece **Emoji**, **Responder** e **Copiar mensagem** (com formatação, em
Markdown ou sem formatação) e, nas suas, **Editar mensagem**,
**Ocultar mensagem** e **Apagar mensagem**. Também dá para
[enviar uma mensagem já oculta](/usando-o-app#mensagens-ocultas), que o amigo só
vê se clicar. Os detalhes estão em [Chat](/usando-o-app#chat); enquetes e
figurinhas continuam exclusivas dos servidores.

O que você começou a escrever numa conversa fica nela, como nos canais: o
texto, os arquivos escolhidos, a mensagem que você está respondendo e uma
edição ainda não salva. Abrir outra conversa ou um servidor e voltar não apaga
nada; o rascunho só some quando você envia a mensagem ou fecha o Monky. Clicar
na prévia de uma resposta leva à mensagem original e a destaca.

O Monky mostra quando a outra pessoa está digitando.
Mensagens seguidas da mesma pessoa no mesmo dia ficam agrupadas sob um único
nome e foto; passe o mouse sobre uma delas para ver o horário. Uma mensagem
que ainda não foi entregue aparece semitransparente e fica normal assim que
chega ao seu amigo. Nos canais dos servidores vale o mesmo: a mensagem fica
semitransparente enquanto está sendo enviada.

::: info Entrega quando vocês se encontram
Uma mensagem só é transmitida quando vocês dois estão online em pelo menos um
servidor em comum. Antes disso, ela fica guardada no seu computador,
semitransparente, e é enviada automaticamente depois. O modo **Aparecer offline**
continua recebendo DMs sem revelar sua presença.
:::

Mensagens novas tocam um som, mostram um aviso e somam um contador no botão
**Home** do trilho, junto com os pedidos de amizade recebidos.

## Privacidade

- As mensagens e os arquivos são **criptografados de ponta a ponta**: só você
  e seu amigo conseguem ler.
- O servidor só repassa os dados cifrados e **não guarda nada**. Ele também
  não informa a terceiros com quem você conversa.
- O histórico fica salvo, cifrado, apenas nos computadores de vocês dois.
- O dono de um servidor pode desligar o repasse de DMs em
  [Configurações do Servidor](/administrar-servidor#mensagens-diretas).

## Arquivos

Arquivos e imagens são enviados diretamente entre vocês, pelo servidor em
comum, enquanto os dois estiverem online. Cada pessoa escolhe o tamanho máximo
que aceita receber em **Configurações → Meu Perfil → Mensagens diretas**
(padrão de 50 MB). Se o arquivo passar do limite do amigo, o Monky avisa
antes do envio.

## Desfazer amizade e bloquear

- **Desfazer amizade** encerra a amizade para os dois. O histórico continua
  no seu computador, somente para leitura.
- **Bloquear** também desfaz a amizade e impede novos pedidos e mensagens
  dessa pessoa. Ela não é avisada do bloqueio. Desbloqueie em
  **Amigos → Bloqueados**.

## Outros dispositivos e backup

Ao exportar a identidade em **Configurações → Meu Perfil → Identidade**,
escolha se a exportação leva os **Amigos** e, opcionalmente, o
**Histórico das conversas**. O histórico pode deixar o código grande demais
para o QR; nesse caso, salve o arquivo.

Quando a mesma identidade está em mais de um computador, o Monky sincroniza
entre eles a lista de amigos, o histórico das conversas (com edições,
exclusões, reações e o que já foi lido), além do seu apelido e da sua foto.
O apelido e a foto mais recentes valem em todos os computadores e também são
os que seus amigos veem nas DMs. A foto viaja numa versão reduzida.

::: info Os dois computadores precisam se encontrar
Assim como as mensagens, a sincronização passa pelos servidores e não fica
guardada neles. Ela acontece quando os dois computadores estão abertos ao
mesmo tempo, conectados a pelo menos um servidor em comum. O que um deles
fez enquanto o outro estava desligado chega ao outro na próxima vez em que
os dois estiverem online juntos.
:::
