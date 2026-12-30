import { coreText } from '../../i18n/text';

export interface ScreenViewer {
  id: string;
  name: string;
  isSelf: boolean;
}

/** Who watches a screen, this person first and the others by name; someone no longer known keeps a neutral name. */
export function listScreenViewers(ids: readonly string[], localId: string | undefined, nameOf: (id: string) => string | undefined): ScreenViewer[] {
  return [...new Set(ids)]
    .map(id => ({ id, name: nameOf(id) ?? coreText('stage.viewerUnknown'), isSelf: id === localId }))
    .sort((a, b) => Number(b.isSelf) - Number(a.isSelf) || a.name.localeCompare(b.name));
}

/** The audience in one sentence; `null` viewers means they are not known yet, or could not be read. */
export function screenViewersSummary(viewers: readonly ScreenViewer[] | null, unavailable = false): string {
  if (!viewers) return coreText(unavailable ? 'stage.viewersUnavailable' : 'stage.viewersLoading');
  const count = viewers.length;
  if (viewers.some(viewer => viewer.isSelf)) {
    return count === 1 ? coreText('stage.viewersOnlyYou')
      : coreText(count === 2 ? 'stage.viewersYouAndOne' : 'stage.viewersYouAndMore', { count: count - 1 });
  }
  return count === 0 ? coreText('stage.viewersEmpty') : coreText(count === 1 ? 'stage.viewersOne' : 'stage.viewersMany', { count });
}
