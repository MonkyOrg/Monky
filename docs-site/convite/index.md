---
# Os dados do convite ficam no trecho após # e nunca chegam ao site; o app e a
# página leem o servidor localmente. O card desta página é igual para todo
# convite: o que mostra o nome do servidor é o dos links de monkyweb.vercel.app
# (`api/invite.ts`), que trazem a pessoa para cá. Os textos são os mesmos de lá.
layout: page
invite: true
search: false
title: Convite para um servidor no Monky
titleTemplate: false
description: Só falta você! Entre no servidor e venha conversar com a gente.
head:
  - - meta
    - name: robots
      content: noindex
  - - meta
    - property: og:type
      content: website
  - - meta
    - property: og:site_name
      content: Monky
  - - meta
    - property: og:locale
      content: pt_BR
  - - meta
    - property: og:url
      content: https://monkyorg.github.io/Monky/convite/
  - - meta
    - property: og:title
      content: Convite para um servidor no Monky
  - - meta
    - property: og:description
      content: Só falta você! Entre no servidor e venha conversar com a gente.
  - - meta
    - property: og:image
      content: https://monkyweb.vercel.app/previa/pt.jpg
  - - meta
    - property: og:image:type
      content: image/jpeg
  - - meta
    - property: og:image:alt
      content: 'Uma chamada do Monky com um lugar vago: falta você.'
  - - meta
    - name: twitter:card
      content: summary_large_image
---
