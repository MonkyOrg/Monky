import { applyAccent, applyHighContrast } from '../theme';
import { preferences } from './preferences';

/** What this launch draws with: a change in Settings takes effect the next time the app opens. */
export const appliedContrast = preferences().accessibility.contrast === 'high';
export const appliedAccent = preferences().accent;

// Styles take their colors when their screens load: these have to be in place before any of them.
applyAccent(appliedAccent);
if (appliedContrast) applyHighContrast();
