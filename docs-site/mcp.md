# Integração com IA por MCP

O Monky Desktop pode disponibilizar ferramentas para qualquer assistente compatível com MCP por HTTP, como Codex CLI, Claude Code, GitHub Copilot CLI ou VS Code. O assistente controla sua identidade nas sessões já conectadas. O Monky precisa continuar em execução, inclusive minimizado.

## Conectar um assistente

1. Abra **Configurações → Integração com IA** no aplicativo desktop.
2. Ative **Habilitar integração**. O Monky mostrará a URL local.
3. Selecione **Adicionar assistente**, informe um nome e escolha os servidores e as ações permitidas. Para autorizar um servidor novo, conecte-se a ele primeiro.
4. Salve. A tela **Conectar um assistente** mostra a URL e a credencial, cada uma com um botão de copiar. A credencial aparece somente nessa tela.
5. Informe os dois na configuração de servidores MCP do seu assistente: a URL como servidor HTTP e a credencial no cabeçalho `Authorization: Bearer <credencial>`. Se preferir, use **Copiar como prompt** e cole o texto no próprio assistente para que ele faça a configuração.
6. Reinicie a sessão do assistente e confira se as ferramentas do Monky aparecem.

Sempre que o cliente permitir, guarde a credencial em uma variável de ambiente ou no armazenamento de segredos dele, em vez de texto puro. No Codex CLI, por exemplo, defina uma variável com a credencial e execute `codex mcp add monky --url <URL> --bearer-token-env-var <VARIÁVEL>`. O cliente do assistente pode ter suas próprias confirmações de ferramentas.

O transporte é **Streamable HTTP**, autenticado por bearer token. O endpoint escuta apenas em `127.0.0.1`; programas executados inteiramente na nuvem não conseguem acessá-lo diretamente. Um programa local pode usar um modelo na nuvem: informações retornadas pelas ferramentas podem ser enviadas ao provedor desse modelo.

## Ferramentas disponíveis

| Permissão | Ferramentas |
| --- | --- |
| Consultar informações, histórico e anexos | `get_state`, `list_servers`, `list_channels`, `list_members`, `read_messages`, `search_messages`, `wait_for_messages`, `read_attachment`, `list_forum_posts`, `get_poll`, `list_events`, `get_call_state` |
| Enviar, editar e reagir a mensagens, posts e enquetes | `send_message`, `edit_message`, `delete_message`, `react_to_message`, `create_forum_post`, `create_poll`, `vote_poll` |
| Criar eventos | `create_event` |
| Entrar e sair de chamadas | `join_call`, `leave_call` |
| Anexar arquivos deste computador e salvar anexos nele | `save_attachment`, `save_dm_attachment` e o campo `filePaths` das ferramentas de envio |
| Ler e enviar mensagens diretas (todas as conversas) | `list_dm_conversations`, `read_dm_messages`, `send_dm`, `read_dm_attachment` |
| Alterar seu status em todos os servidores | `set_status` |

Uma ferramenta só aparece para o assistente quando todas as permissões que ela usa foram concedidas. `save_dm_attachment`, por exemplo, exige mensagens diretas e arquivos.

`list_servers` retorna a referência `sessionRef` de cada conexão autorizada. Use-a nas operações seguintes; depois de reconectar, consulte a lista novamente. As operações não mudam o servidor ou o canal visível na interface. A leitura de histórico não marca mensagens como lidas.

### Mensagens

`read_messages`, `search_messages` e `wait_for_messages` trazem autor, resposta, reações, edição, exclusão, enquete e os dados de cada anexo (nome, tipo, tamanho e dimensões). `list_channels` indica os canais com mensagens não lidas e menções, e quem está em cada canal de voz. Posts de fórum são canais com `forumId`; leia um post e suas respostas com `read_messages`.

`wait_for_messages` espera até 20 segundos por mensagens novas em um canal. Informe em `afterTimestamp` o `createdAt` da mensagem mais recente que já viu, para não perder as que chegaram entre duas chamadas.

`send_message` exige um UUID em `clientMessageId`; reutilize o mesmo UUID ao repetir a mesma tentativa. O servidor precisa anunciar `chat-delivery`, que evita entregar a mesma tentativa duas vezes. A mensagem pode responder a outra (`replyToMessageId`) e anexar arquivos locais. Comandos de bots não são executados.

O assistente só edita ou apaga mensagens suas que já recebeu por uma das ferramentas nesta conexão. Reagir de novo com o mesmo emoji não muda nada e é confirmado normalmente.

### Anexos e arquivos

`read_attachment` entrega o conteúdo ao assistente: imagens PNG, JPEG, GIF e WebP como imagem, áudios como áudio e arquivos de texto como texto, até 10 MB. O endereço do arquivo no servidor não é revelado. Vídeos, PDFs, arquivos compactados e arquivos maiores retornam `inline_unavailable` ou `too_large`; nesses casos use `save_attachment`, que salva o arquivo na pasta `automation-files` do perfil do Monky e devolve o caminho. Arquivos dessa pasta são apagados depois de 7 dias. Só é possível ler anexos de mensagens que o assistente já recebeu nesta conexão.

Para anexar, informe caminhos absolutos em `filePaths` (até 10 arquivos). O Monky lê os arquivos, e o limite de tamanho do servidor continua valendo. Essa permissão deixa o assistente enviar qualquer arquivo que sua conta do computador consiga ler: conceda-a só a assistentes em que confia.

### Fórum, enquetes e eventos

`create_forum_post` cria um post com título, texto e anexos. `create_poll` exige `clientMessageId`, de 2 a 10 opções e uma duração ou um limite de votantes. `vote_poll` substitui o seu voto; `get_poll` mostra os totais.

Eventos são únicos, sem imagens ou recorrência, com audiência padrão do aplicativo. Informe início e término em milissegundos desde Unix epoch, um fuso IANA, como `America/Sao_Paulo`, e a localização. A listagem inclui eventos agendados e ativos. O servidor precisa oferecer `server-community` e seu usuário precisa ter permissão para criar eventos.

### Chamadas

Uma nova entrada em chamada começa mutada e sem capturar o microfone. Você pode desmutar manualmente pelo aplicativo. O assistente não recebe áudio da chamada. Outra chamada ativa deve ser encerrada explicitamente antes de uma nova entrada. `leave_call` só encerra a sessão e a sala indicadas e confirma a liberação local, inclusive durante uma reconexão, sem esperar uma confirmação remota de saída.

### Mensagens diretas e status

Mensagens diretas pertencem à sua identidade, não a um servidor: a permissão vale para todas as conversas, mesmo que o assistente esteja autorizado em um só servidor. O `peer` é a chave pública do amigo, retornada por `list_dm_conversations`. `read_dm_messages` não marca a conversa como lida. `send_dm` não pode ser repetido com segurança: uma nova chamada envia outra mensagem.

`set_status` muda a presença (`online`, `brb`, `custom` ou `invisible`) e o status personalizado em todos os servidores conectados, como a escolha feita no aplicativo.

### Resultados incertos

Se uma escrita retornar `unknown_outcome`, confira o destino antes de repetir: perder a resposta não significa que a ação deixou de acontecer. Criações de eventos e posts, exclusões e mensagens diretas não são repetidas automaticamente.

## Gerenciar acesso

Na mesma aba, **Editar** altera os servidores e as capacidades. **Conectar novamente** pede confirmação, gera uma nova credencial e mostra outra vez a tela de conexão; o token anterior deixa de funcionar na hora. Como o Monky guarda apenas o hash da credencial, essa é a forma de recuperar os dados de conexão. **Revogar acesso** impede novas chamadas e cancela operações pendentes. Ações que já chegaram ao servidor não são desfeitas. As permissões do servidor continuam valendo.

Depois de alterar permissões, reconecte o assistente para atualizar seu catálogo de ferramentas.

**Atividade recente** mantém as últimas 100 operações, com assistente, ação, horário e resultado. Conteúdo de mensagens e credenciais não entram nesse registro. Tokens são armazenados apenas como hashes no perfil do aplicativo.

A URL permanece a mesma entre reinicializações. Se a porta estiver ocupada, use **Gerar outra URL** e atualize a configuração do assistente. Monky Dev e instalações normais têm perfis, credenciais e portas separados.

## Validação em desenvolvimento

```powershell
npm run build
npm run test:mcp --workspace=apps/client
npm run start --workspace=apps/client
```

`test:mcp` verifica contratos, autenticação, cancelamento, anexos, arquivos locais, configurações PT/EN e um servidor descartável da mesma branch com dois participantes em P2P e SFU. Não usa microfone físico nem perfis da instalação. Para validação manual, crie um servidor descartável no Monky Dev e siga a configuração do assistente acima; valide mensagens, anexos, eventos e chamadas antes de continuar a publicação.
