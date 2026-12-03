# Catálogo de executáveis de jogos

`games.json` liga o executável de um jogo ao nome dele. A presença de jogo
(`apps/client/src/main/gamePresence/`) recorre a ele por último, só para um
programa aberto que não veio da Steam, de outra loja instalada nem da lista de
jogos que a pessoa adicionou à mão.

## De onde vem

A lista é derivada da lista pública de aplicativos detectáveis do Discord:
<https://discord.com/api/v10/applications/detectable>. Não é um endpoint
documentado. O que muda nos dados:

- **Fica:** o nome do jogo e os executáveis de Windows dele, em minúsculas e com
  `/` como separador.
- **Sai:** os ids do Discord, os hashes de ícone e capa, as classificações
  etárias, os gêneros, as lojas, os apelidos, os executáveis de outros sistemas e
  tudo o que diz respeito ao overlay do Discord.

## Curadoria

`generate.mjs` aplica estas regras, e `curation.json` guarda os dados que elas
usam:

- Só executáveis `.exe` de Windows. Os marcados como launcher saem, porque abrir
  o launcher ainda não é jogar.
- Um caminho que dois jogos usam sai dos dois.
- Um nome de arquivo sem pasta (`hollow_knight.exe`) só fica se nenhum outro jogo
  usar o mesmo nome e se ele não estiver em `genericExecutables` (`game.exe`,
  `launcher.exe`, `javaw.exe`...). Com pasta (`spider-man 3/game.exe`), a pasta
  basta para distinguir.
- Os jogos de `excludedNames` saem inteiros: são ferramentas ou programas que
  ficam abertos o tempo todo, e não jogos.

Instaladores, atualizadores, relatórios de falha e antitrapaça não são filtrados
aqui. Quem os descarta é a própria detecção
(`gamePresence/executables.ts`), que vale para todas as fontes e não só para
este catálogo.

## Atualizar

Rodado à mão por quem desenvolve o Monky, nunca pelo CI. O resultado entra num
PR e é revisado como qualquer outra mudança:

```powershell
npm run build --workspace=packages/shared
node apps/client/game-catalog/generate.mjs
```

Para gerar a partir de uma cópia salva da lista, use `--input <arquivo.json>`.
Se um programa aparecer como jogo por engano, acrescente o nome dele em
`excludedNames` e gere de novo.

## Remover

O catálogo é opcional. Para tirá-lo do Monky:

1. Apague esta pasta.
2. Tire `game-catalog/games.json` de `build.files` em `apps/client/package.json`.

Sem `games.json`, a detecção continua com a Steam, as outras lojas e os jogos
adicionados à mão, e nada mais precisa mudar.
