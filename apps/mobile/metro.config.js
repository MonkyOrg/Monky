// Metro bundles the app together with the shared packages of the repository.
// Their compiled output (dist/) is used, so build them first (`npm run build:mobile-deps` at the root).
// Every third-party module resolves from this app's node_modules only: one copy of each, the
// versions this app's lockfile pins, whatever the desktop installed at the root. Metro only sees
// files inside the project and the watch folders, so the root node_modules stays out even with the
// usual lookup through parent folders, which nested installs (expo/node_modules/expo-asset) need.
const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const projectRoot = __dirname;
const repoRoot = path.resolve(projectRoot, '..', '..');
const packages = ['shared', 'client-core', 'dm'];

const config = getDefaultConfig(projectRoot);
config.watchFolders = packages.map(name => path.join(repoRoot, 'packages', name));
config.resolver.nodeModulesPaths = [path.join(projectRoot, 'node_modules')];
// A package's own install (npm nests a version the root could not hoist) stays out too.
const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
config.resolver.blockList = [
  ...[config.resolver.blockList].flat().filter(Boolean),
  ...packages.map(name => new RegExp(`^${escapeRegExp(path.join(repoRoot, 'packages', name, 'node_modules'))}[\\\\/]`)),
];
config.resolver.extraNodeModules = Object.fromEntries(
  packages.map(name => [`@monky/${name}`, path.join(repoRoot, 'packages', name)]),
);

module.exports = config;
