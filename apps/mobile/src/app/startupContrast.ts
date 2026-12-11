import { applyHighContrast } from '../theme';
import { preferences } from './preferences';

/** Whether this launch draws in high contrast: a change in Settings takes effect the next time the app opens. */
export const appliedContrast = preferences().accessibility.contrast === 'high';

// Styles take their colors when their screens load: high contrast has to be in place before any of them.
if (appliedContrast) applyHighContrast();
