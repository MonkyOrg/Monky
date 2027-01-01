import { createRequire } from 'module';
import type * as H264Parser from 'h264-profile-level-id';

const PARSER = 'h264-profile-level-id';
/** H.264 Main Level 6 (4K120), the highest profile the router offers for screens. */
const HIGHEST_ROUTER_PROFILE = '4d003c';

function readsHighestProfile(requireParser: NodeJS.Require): boolean {
  try {
    const parser: typeof H264Parser = requireParser(PARSER);
    return parser.parseProfileLevelId(HIGHEST_ROUTER_PROFILE) !== undefined;
  } catch {
    return false; // Node before 22.12 cannot require an ES module.
  }
}

/**
 * Makes a package that requires the H.264 parser get one that knows Level 6.
 *
 * The published parser stops at 5.2 and we ship a patched copy, but npm decides
 * where each copy goes: a newer release of the parser lands inside mediasoup's
 * own folder, and the router then refuses every screen in H.264 Main. Newer
 * releases are ES modules, whose exports are read-only, so the whole module is
 * replaced in the require cache. Does nothing if that copy already knows Level 6.
 */
export function ensureLevel6Parser(requireFromConsumer: NodeJS.Require): boolean {
  if (!readsHighestProfile(requireFromConsumer)) {
    require(PARSER); // Puts our copy in the cache; nothing else is guaranteed to have loaded it.
    require.cache[requireFromConsumer.resolve(PARSER)] = require.cache[require.resolve(PARSER)];
  }
  return readsHighestProfile(requireFromConsumer);
}

/** Runs on import: it must happen before mediasoup loads and keeps its own reference. */
export const routerReadsLevel6 = ensureLevel6Parser(createRequire(require.resolve('mediasoup')));
