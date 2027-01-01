'use strict';

// Decides whether a pull request changes only documentation or the website, so CI can skip the
// build, package, native and DOM lanes and report their required checks as not applicable. Only
// files positively known to stay out of the app and its tests qualify: a wrong "docs only" merges
// untested code, while a wrong "code" only costs CI minutes. The "Site do Monky" job builds the
// website in every PR.
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

const DOCUMENTATION = [
  /^[^/]+\.md$/u,
  /^docs\/.+\.md$/u,
  /^docs-site\/.+\.(?:md|mmd|png|jpe?g|gif|webp|svg)$/u,
  // The website: theme, generators, data loaders, fonts and videos. Anything else in public/ is
  // code, like the SDK installers that the SDK tests run.
  /^docs-site\/(?:\.vitepress|diagramas|og|scripts)\/.+$/u,
  /^docs-site\/[^/]+\.data\.ts$/u,
  /^docs-site\/public\/(?:fonts|videos)\/.+$/u,
  // The tools that record the app for the website. No CI job runs them.
  /^scripts\/docs-(?:screenshots|videos)\.js$/u,
  /^scripts\/docs-screenshots\/.+$/u,
];

// Pages that the "Bot interactions and SDK package" job reads: the package READMEs it packs and
// installs (scripts/pack-bot-sdk.js, scripts/pack-cli.js) and the Cosign command it checks
// against the release workflow (scripts/test-native-ci.js).
const TESTED_PAGES = new Set([
  'docs-site/bots-desenvolvimento.md',
  'docs-site/en/bots-desenvolvimento.md',
  'docs-site/cli.md',
  'docs-site/verificar-releases.md',
  'docs-site/en/verificar-releases.md',
]);

function isDocumentation(file) {
  return !TESTED_PAGES.has(file) && DOCUMENTATION.some(pattern => pattern.test(file));
}

function docsOnly(files) {
  return files.length > 0 && files.every(isDocumentation);
}

// A pull_request run checks out the PR merged into its base, and the first parent is that base.
function changedFiles(git = args => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })) {
  git(['rev-parse', '--verify', 'HEAD^2']);
  return git(['--no-pager', 'diff', '--no-renames', '--name-only', '-z', 'HEAD^1', 'HEAD', '--'])
    .split('\0').filter(Boolean);
}

function main() {
  let result = false;
  try {
    const files = changedFiles();
    for (const file of files) console.log(`${isDocumentation(file) ? 'documentação' : 'código      '}  ${file}`);
    result = docsOnly(files);
  } catch (error) {
    console.log(`::warning::Não foi possível ler o diff do PR (${error.message.trim()}). Todas as lanes vão rodar.`);
  }
  console.log(result
    ? 'PR só de documentação ou do site: as lanes do app são marcadas como não aplicáveis.'
    : 'O PR muda mais do que documentação e site: todas as lanes rodam.');
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `docs-only=${result}\n`);
}

module.exports = { isDocumentation, docsOnly, changedFiles, TESTED_PAGES };
if (require.main === module) main();
