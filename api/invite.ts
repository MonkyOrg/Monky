import { serverInviteNameFromPath, serverInviteSiteUrl, type ServerInviteLanguage } from '@monky/shared';

const texts = {
  'pt-BR': {
    unnamed: 'Convite para um servidor no Monky',
    named: 'Convite para um servidor no Monky. Só falta você!',
    description: 'Só falta você! Entre no servidor e venha conversar com a gente.',
    imageAlt: 'Uma chamada do Monky com um lugar vago: falta você.',
    opening: 'Abrindo o convite…',
    open: 'Abrir convite',
  },
  en: {
    unnamed: 'Invitation to a Monky server',
    named: 'Invitation to a server on Monky. We\'re just missing you!',
    description: 'We\'re just missing you! Join the server and hang out with us.',
    imageAlt: 'A Monky call with an empty seat: missing you.',
    opening: 'Opening the invitation…',
    open: 'Open invitation',
  },
} as const;

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);

/**
 * The page behind `/convite/<server name>` and `/invite/<server name>`. Chat
 * apps read its Open Graph card, which is why the name is in the path: they
 * never receive the fragment. People only pass through it: `invite-open.js`
 * takes them, fragment included, to the invitation page of the website.
 *
 * It answers the same to everyone and never sees the server address, the
 * password or the keys. There is no `og:url`: some apps open that address
 * instead of the shared link, and it would come without the fragment.
 */
export function GET(request: Request): Response {
  const url = new URL(request.url);
  const language: ServerInviteLanguage = url.pathname.startsWith('/invite/') ? 'en' : 'pt-BR';
  const text = texts[language];
  const name = serverInviteNameFromPath(url.pathname);
  const title = escapeHtml(name ?? text.unnamed);
  const description = escapeHtml(name ? text.named : text.description);
  const image = escapeHtml(new URL(`/previa/${language === 'en' ? 'en' : 'pt'}.jpg`, url).href);

  return new Response(`<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="robots" content="noindex">
<meta name="description" content="${description}">
<meta name="theme-color" content="#5865f2">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Monky">
<meta property="og:locale" content="${language === 'en' ? 'en_US' : 'pt_BR'}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:image" content="${image}">
<meta property="og:image:type" content="image/jpeg">
<meta property="og:image:alt" content="${escapeHtml(text.imageAlt)}">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/apple-touch-icon.png">
<style>
body { min-height: 100vh; margin: 0; display: grid; place-content: center; justify-items: center; gap: 16px; padding: 24px; box-sizing: border-box; background: #0c0e15; color: #f0f3f6; font: 16px/1.5 system-ui, sans-serif; text-align: center; overflow-wrap: anywhere; }
h1, p { margin: 0; }
h1 { font-size: 24px; }
p { color: #9da7b3; }
a { padding: 12px 20px; border-radius: 10px; background: #5865f2; color: #fff; font-weight: 600; text-decoration: none; }
a:focus-visible { outline: 3px solid #a2a8ff; outline-offset: 3px; }
</style>
</head>
<body>
<h1>${title}</h1>
<p>${text.opening}</p>
<a id="open" href="${serverInviteSiteUrl(language)}">${text.open}</a>
<script src="/invite-open.js"></script>
</body>
</html>
`, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, s-maxage=86400',
    },
  });
}
