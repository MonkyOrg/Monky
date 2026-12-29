---
description: "Baixe a versão mais recente do Monky para Windows, macOS, Android ou iPhone, escolha o arquivo certo e veja como instalar e atualizar."
title: Download
---

# Download

Os botões abaixo apontam direto para os arquivos da última release — não é preciso procurar nada no GitHub. Se preferir não instalar, use a [versão web](https://monkyweb.vercel.app/) no navegador.

<DownloadPanel lang="pt" />

## Qual arquivo escolher

| Sistema | Arquivo | Observação |
|---|---|---|
| Windows 10/11 (x64) | `Monky-<versão>-win-x64-setup.exe` | Instalador — permite escolher a pasta |
| Windows 10/11 (x64) | `Monky-<versão>-win-x64-portable.exe` | Não instala nada, é só executar |
| macOS (Intel / Apple Silicon) | `Monky-<versão>-mac-<arch>.dmg` | Escolha `x64` (Intel) ou `arm64` (M1/M2/M3+) |
| Android 7.0 ou mais novo | `Monky-<versão>-android.apk` | Instale direto no celular |
| iPhone e iPad (iOS 16.4 ou mais novo) | `Monky-<versão>-ios.ipa` | Sem assinatura da Apple: veja [iPhone e iPad](#iphone-e-ipad) |

## Depois de baixar

Windows e macOS podem exibir um aviso porque o aplicativo ainda não tem
assinatura de distribuição reconhecida por esses sistemas. Um aviso não
prova, por si só, nem corrupção nem segurança.

Antes de autorizar a execução, confirme a origem oficial e
[verifique a release](/verificar-releases). Com o arquivo conferido:

- **Windows**: quando o SmartScreen oferecer a opção, use _Mais informações › Executar assim mesmo_.
- **macOS**: tente abrir pelo menu de contexto do aplicativo e consulte **Privacidade e Segurança** nos Ajustes do Sistema. As opções variam com a versão do macOS.

### macOS: "O aplicativo está danificado e não pode ser aberto"

Essa mensagem pode decorrer da quarentena do Gatekeeper e da ausência de
notarização. Não descarte um download incompleto ou alterado: confira o
checksum do `.dmg` original antes de mudar proteções do sistema.

Depois de conferir a origem, mover o **Monky.app** para *Aplicativos* e
decidir autorizar essa cópia, remova apenas a quarentena desse aplicativo:

```bash
xattr -dr com.apple.quarantine /Applications/Monky.app
```

Tente abrir novamente. Se continuar bloqueado, preserve a mensagem de erro
e confira a compatibilidade do sistema. Não desative o Gatekeeper globalmente
nem remova proteções de outras pastas para tentar resolver.

### Android

Abra o `.apk` no celular. Na primeira vez, o Android pede para permitir que o
navegador (ou o gerenciador de arquivos) instale apps: permita só para ele.
Uma versão nova instala por cima da anterior e mantém a identidade e as
configurações.

### iPhone e iPad

O `.ipa` ainda não tem a assinatura da Apple, que só a conta de desenvolvedor
da Apple dá. Por isso o iPhone não o instala pelo navegador: instale pelo
computador com o [AltStore](https://altstore.io) ou o
[Sideloadly](https://sideloadly.io), que assinam o app com o seu Apple ID.

- Com um Apple ID gratuito, essa assinatura vale 7 dias. O AltStore a renova
  sozinho enquanto o computador está na mesma rede; no Sideloadly, instale de novo.
- Ainda não dá para instalar pelo TestFlight nem pela App Store.

## Atualizações

O app avisa quando sai uma versão nova. Você também pode conferir em
**Configurações › Sobre e Updates › Verificar atualizações**.

Durante a verificação ou o download, use **Cancelar** ou o **×** do aviso para
interromper a operação. Depois que a instalação começar (ou a imagem de
instalação for aberta no macOS), não é mais possível cancelar pelo Monky.

Se você hospeda servidores neste computador, o app confere os bots cadastrados
antes de atualizar, mesmo com o servidor parado ou o bot offline. Havendo um
último protocolo registrado incompatível, o aviso identifica o servidor e o bot;
você pode escolher **Agora não** ou **Instalar mesmo assim**. Se a compatibilidade
não puder ser confirmada, pode **Tentar novamente**, fechar o aviso ou
**Instalar sem verificar**. Quem apenas entra em servidores remotos não recebe
esse aviso: atualizar o cliente não atualiza esses servidores nem seus bots.

No Windows a atualização é aplicada sozinha: o Monky baixa, instala e reabre.

No macOS o sistema não permite substituir um aplicativo que está em uso, então o Monky baixa o `.dmg`, abre a janela de instalação e **se fecha sozinho** logo em seguida. Arraste o Monky para a pasta *Aplicativos*, confirme a substituição e abra o app de novo.

Para conferir se o arquivo baixado é mesmo o que publicamos, veja [Verificar Releases](/verificar-releases) — toda release traz checksums SHA-256 e assinatura Cosign.

## Sobre o canal beta

As betas saem antes da versão estável e servem para testar o que está por vir. Elas passam pelo mesmo processo de build e assinatura, mas podem conter problemas que ainda não apareceram. Se você só quer usar o Monky, fique na estável.

Dá para receber betas pelo próprio app, sem baixar nada à mão, em
**Configurações › Sobre e Updates**.

### Voltar para uma versão anterior

Se uma versão nova trouxe um problema, ou você quer sair de uma beta, use
**Instalar uma versão anterior**, também em **Configurações › Sobre e Updates**.
Clique em **Escolher versão**, selecione a versão e confirme. O Monky baixa essa
versão, fecha e abre de novo nela, como numa atualização. Todas as versões
anteriores aparecem na lista, e as mais antigas vão sendo carregadas conforme
você rola até o fim dela. As que não podem ser instaladas no seu computador
ficam desativadas, com o motivo ao lado: sem instalador para o seu sistema,
anteriores à v35.0.8-beta (já não entram nos servidores atuais) ou incapazes de
abrir os dados dos servidores hospedados nele.

- Saindo de uma beta para uma versão estável, o recebimento de betas é
  desligado.
- O Monky não volta a oferecer, sozinho, a versão de onde você saiu: ele só
  avisa quando sair uma mais nova que ela. **Verificar atualizações** continua
  mostrando o que houver.
- Servidores nunca voltam de versão. Se você hospeda servidores neste
  computador, as versões que não abrem os dados deles aparecem desativadas, e o
  Monky confere de novo antes de instalar. Se algum já usa dados de uma versão
  mais nova, a instalação é recusada e o aviso diz qual servidor impede.

O CLI do servidor não faz esse caminho: `monky update` nunca instala uma versão
mais antiga.

## Sobre o CLI

O CLI serve para hospedar um servidor sem interface gráfica, como em uma VPS. A referência completa dos comandos está em [Monky CLI](/cli), e o guia de hospedagem em [Hospedar em VPS](/hospedar-em-vps).
