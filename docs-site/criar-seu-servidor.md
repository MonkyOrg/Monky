---
description: "Hospede um servidor do Monky pelo próprio aplicativo: nome, senha, opções avançadas e modo de voz SFU ou P2P."
---

# Criar Seu Servidor

::: warning O servidor roda no seu computador
Não funciona como no Discord: ele sai do ar quando você sai do Monky ou
desliga o computador, e amigos de outra rede precisam de porta liberada, VPN
ou VPS para entrar. Veja as [perguntas frequentes](/faq).
:::

Escolha onde o servidor vai ficar e siga os passos. O texto abaixo detalha a
criação pelo aplicativo.

<ServerGuide />

Na Home, clique no botão **+** no trilho de servidores e escolha
**Criar meu servidor**. Basta dar um nome e, se quiser, uma senha. O servidor já
nasce com um canal de texto e um de voz, que você renomeia ou completa depois.
O Monky usa o nickname global salvo em **Meu Perfil**.

Em **Opções avançadas** ficam a porta local, o limite de membros e o
[modo de voz](#modos-de-voz-e-midia-p2p-mesh-vs-sfu). Os valores sugeridos
servem para a maioria dos servidores.

<AppScreenshot src="/screenshots/criar-servidor-pt.png" alt="Formulário Criar meu servidor com as opções avançadas abertas: a escolha entre SFU e P2P Mesh e a estimativa de quantas pessoas o servidor aguenta." caption="O aplicativo hospeda na sua máquina. A disponibilidade pela internet depende também da rede e do firewall." />

Clique em **Criar e Iniciar Servidor**. O servidor sobe na sua máquina, escuta em todas as interfaces de rede na porta escolhida e abre para visualização. Entrar em um canal de voz é uma ação separada.

Servidores criados ficam salvos (até 10) e aparecem no trilho como qualquer
outro servidor. Clique com o botão direito no ícone para **Iniciar** ou
**Parar**, abrir o **Monitor** (enquanto estiver rodando) ou **Excluir servidor e
dados locais**. Excluir é permanente: após confirmação, o Monky para o servidor
e apaga mensagens, canais, membros e arquivos deste computador. Cancelar a
parada ou uma falha na exclusão preserva a entrada na lista.

**Remover conexão da lista** aparece para conexões que não são servidores
criados neste Monky: retira apenas o endereço salvo, sem apagar o servidor.
Servidores criados continuam no trilho para poderem ser iniciados novamente;
para apenas deixá-los offline, use **Parar**.

Ao clicar no servidor próprio, o Monky consulta sua instância hospedada, não
apenas a resposta de rede naquele endereço. Se estiver parado, pede confirmação
para iniciar. O login só começa depois de a inicialização ser confirmada; se
falhar, o app informa o erro de início sem tentar entrar em outro processo
que esteja respondendo na mesma porta.

Você pode manter vários servidores seus rodando ao mesmo tempo, cada um na sua
porta. O formulário já sugere uma porta livre e não aceita a porta de outro
servidor seu. Iniciar um servidor offline pelo trilho de servidores preserva a
chamada atual, inclusive câmera, compartilhamentos e mute, e nunca desliga
outro servidor que esteja rodando.

Voltar à Home pela casinha não desconecta servidores nem encerra a chamada.
Para iniciar outro servidor salvo sem sair da chamada, use sua entrada no
trilho lateral.

## Convidar amigos

Dentro do servidor, clique no **nome do servidor** › **Convidar Amigos**. Clique em **Copiar convite** e mande o link para seus amigos.

O mesmo link serve para todo mundo. Ele leva os endereços do servidor que podem funcionar, e o Monky de quem recebe encontra sozinho o que funciona. A tela mostra quem consegue entrar:

| Quem entra | O que precisa |
|---|---|
| Quem está na mesma casa que o servidor | Nada: basta o mesmo Wi-Fi ou cabo |
| Quem está em outro lugar, pela internet | A porta do servidor [liberada no roteador](#liberar-acesso-pela-internet) |
| Quem está na sua VPN (Radmin VPN, Hamachi, ZeroTier ou Tailscale) | A VPN aberta e na mesma rede, sem mexer no roteador |

Quem recebe o convite consegue ver esses endereços. Para escolher quais vão no link, ou acrescentar um domínio, abra **Opções avançadas**.

## Modos de Voz e Mídia (P2P Mesh vs SFU)

Ao criar ou administrar o servidor, você escolhe o modo de voz e vídeo:
- **SFU Centralizado (mediasoup), o padrão ao criar:** O fluxo de cada membro é enviado uma única vez ao servidor, que repassa aos demais participantes. Economiza CPU e upload de quem transmite telas em 1080p60, mas usa a banda de quem hospeda. Com o SFU escolhido, abra **Quantas pessoas o servidor aguenta?** e informe a velocidade de upload para ver uma estimativa. O CLI também mostra essa estimativa.
- **P2P Mesh:** O áudio e vídeo tentam um caminho direto entre participantes. Sem relay, o servidor não encaminha essa mídia; se TURN for necessário, o relay usa banda para repassá-la.

## Liberar acesso pela internet

- **Porta TCP principal:** Libere a porta `3000` (ou a escolhida) no firewall e configure o port forwarding no roteador.
- **Portas para o SFU (mediasoup):** No modo SFU, o padrão, libere também a porta `40000` — em UDP e em TCP — no roteador/firewall; sem ela, os amigos entram, mas não há voz nem tela (quem já liberou a faixa `40000-49151` não precisa mudar nada). Numa VPS, veja [Abrindo as portas do Modo SFU](/hospedar-em-vps#abrindo-as-portas-do-modo-sfu).
- **Sem mexer no roteador:** É possível usar uma VPN como Radmin VPN, Hamachi, ZeroTier ou Tailscale.
- **Conexão segura (wss://) sem domínio:** Com IP público e porta aberta, clique com o botão direito no ícone do servidor e abra **Conexão segura automática**. O servidor obtém e renova sozinho um certificado da Let's Encrypt para o seu IP; para isso, a porta `80` (TCP) também precisa estar aberta e redirecionada para este computador. Não funciona por VPN, CGNAT ou só rede local. Veja [`monky tls`](/cli#monky-tls).
- **Atrás de um proxy reverso ou túnel:** Clique com o botão direito no ícone do servidor e abra **Proxy reverso** para informar os endereços dos seus proxies. Sem isso, todos dividem o mesmo limite de tentativas de login. Veja [Atrás de um proxy reverso](/hospedar-em-vps#atras-de-um-proxy-reverso).

## Administrar

Em **Configurações do Servidor** é possível renomear o servidor, alterar/remover
senha, alternar P2P/SFU e ajustar limites e Soundboard. Use **+** para criar
canais e **Mais opções** no canal para editar ou excluir.
O [guia de administração](/administrar-servidor) detalha cargos, canais privados
e moderação.

As edições aplicam imediatamente, e campos de texto aplicam ao terminar a
edição. **Pronto** fecha a janela; não há uma etapa final de salvar. Enquanto
uma operação aguarda confirmação do servidor, o fechamento fica bloqueado.
Falhas são mostradas e permitem correção e nova tentativa.

O limite conta **membros cadastrados**, não quem está online: uma pessoa ocupa a vaga a partir da primeira entrada, mesmo desconectada. Para liberar a vaga, expulse o membro. Com o limite desligado, o servidor aceita quantas pessoas quiserem entrar.

## Monitor do Servidor

Abra **nome do servidor › Monitor do Servidor** para consultar o servidor
conectado, inclusive quando ele roda em uma VPS. Administradores têm acesso;
outros membros precisam da permissão **Visualizar monitor do servidor** em um
cargo. **Gerenciar servidor**, sozinho, não concede esse acesso. O servidor
confere a autorização em cada solicitação; não é necessário hospedar nada
na máquina do cliente.

Para o servidor hospedado no próprio dispositivo, a ação **Monitor** no menu de
contexto do trilho continua abrindo o monitor explicitamente local, separado do
servidor remoto em foco.

O painel traz:

- **Métricas ao vivo**, atualizadas a cada 3 segundos: tempo ativo, pessoas conectadas, membros registrados (e o limite, quando houver), canais e mensagens.
- **Logs recentes**, com filtro por nível (`INFO`, `WARN`, `ERROR`), busca por texto, rolagem automática e cópia dos registros visíveis. **Limpar visualização** limpa apenas esta janela, sem apagar o histórico do servidor.

O histórico em memória é limitado. Os logs remotos apresentam resumos
operacionais protegidos, sem credenciais, dados privados ou detalhes do sistema;
os detalhes completos ficam com quem hospeda o servidor, inclusive por
[`monky logs`](/hospedar-em-vps). Trocar de servidor fecha o monitor remoto.
Desconexão ou perda da permissão interrompe as consultas e remove os dados
retidos na janela, sem desconectar você do Monky.
