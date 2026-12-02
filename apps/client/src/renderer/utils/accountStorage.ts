type AccountStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

let guestMemory: Map<string, string> | null = null;

/**
 * Where what belongs to the person signed in is kept: saved servers, profile,
 * favorites, recent activity. A guest keeps it in memory only, so nothing a
 * guest does outlives the tab or the app, and a guest never sees what this
 * device saved for someone else. Device preferences stay in `localStorage`.
 */
export const accountStorage: AccountStorage = {
  getItem: key => guestMemory ? guestMemory.get(key) ?? null : localStorage.getItem(key),
  setItem: (key, value) => {
    if (guestMemory) guestMemory.set(key, value);
    else localStorage.setItem(key, value);
  },
  removeItem: key => {
    if (guestMemory) guestMemory.delete(key);
    else localStorage.removeItem(key);
  },
};

/** Entering guest mode starts from an empty memory; leaving it drops that memory. */
export function setGuestStorage(guest: boolean): void {
  if (guest === (guestMemory !== null)) return;
  guestMemory = guest ? new Map() : null;
}
