// Used by api/invite.ts: only the browser has the fragment, where the invitation is.
const link = document.getElementById('open');
link.href += location.hash;
location.replace(link.href);
