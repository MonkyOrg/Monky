---
# The invitation data lives after # and never reaches the site; the app and the
# page read the server locally. This page's card is the same for every
# invitation: the one with the server name belongs to the monkyweb.vercel.app
# links (`api/invite.ts`), which bring people here. The texts match those.
layout: page
invite: true
search: false
title: Invitation to a Monky server
titleTemplate: false
description: We're just missing you! Join the server and hang out with us.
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
      content: en_US
  - - meta
    - property: og:url
      content: https://monkyorg.github.io/Monky/en/convite/
  - - meta
    - property: og:title
      content: Invitation to a Monky server
  - - meta
    - property: og:description
      content: We're just missing you! Join the server and hang out with us.
  - - meta
    - property: og:image
      content: https://monkyweb.vercel.app/previa/en.jpg
  - - meta
    - property: og:image:type
      content: image/jpeg
  - - meta
    - property: og:image:alt
      content: 'A Monky call with an empty seat: missing you.'
  - - meta
    - name: twitter:card
      content: summary_large_image
---
