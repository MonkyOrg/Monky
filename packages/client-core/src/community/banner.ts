import type { CommunitySnapshot, LiveAction, NativeLiveForm, NativePoll, ServerEventPublic } from '@monky/shared';

/** Something happening now that a server shows above its channels: an event started, a live action, poll or form. */
export interface CommunityBannerItem {
  /** Changes when the same item runs again, so a closed banner comes back for the next occurrence. */
  key: string;
  event?: ServerEventPublic;
  action?: LiveAction;
  poll?: NativePoll;
  form?: NativeLiveForm;
}

/** What the banner goes through, leaving out the ones the person closed. */
export function communityBannerItems(
  snapshot: CommunitySnapshot | null, hidden: { has(key: string): boolean },
): CommunityBannerItem[] {
  if (!snapshot) return [];
  return [
    ...snapshot.events.filter(event => event.status === 'active')
      .map(event => ({ key: `event:${event.id}:${event.occurrence}`, event })),
    ...snapshot.liveActions.map(action => ({ key: `action:${action.id}:${action.createdAt}`, action })),
    ...(snapshot.polls ?? []).map(poll => ({ key: `poll:${poll.id}:${poll.createdAt}`, poll })),
    ...(snapshot.nativeForms ?? []).map(form => ({ key: `form:${form.id}:${form.createdAt}`, form })),
  ].filter(item => !hidden.has(item.key));
}

/** The banner's title for an item. */
export function communityBannerTitle(item: CommunityBannerItem): string {
  return item.event?.title ?? item.action?.title ?? item.poll?.question ?? item.form?.form.title ?? '';
}

/** How many live actions, polls and forms run now. */
export function communityLiveCount(snapshot: CommunitySnapshot | null): number {
  return snapshot ? snapshot.liveActions.length + (snapshot.polls?.length ?? 0) + (snapshot.nativeForms?.length ?? 0) : 0;
}

/** How many events are coming or running now. */
export function communityUpcomingCount(snapshot: CommunitySnapshot | null): number {
  return snapshot ? snapshot.events.filter(event => event.status === 'scheduled' || event.status === 'active').length : 0;
}
