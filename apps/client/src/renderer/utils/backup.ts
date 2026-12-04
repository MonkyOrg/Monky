import { connectionStore } from '../stores/connectionStore';
import { settingsStore } from '../stores/settingsStore';
import { clientLog } from '../core/ClientLogService';
import { accountStorage } from './accountStorage';

/**
 * What travels with the identity besides the key (#472): the profile, always,
 * and the saved servers and app settings when chosen.
 *
 * All of this lives in the renderer's storage (in memory for a guest), so the
 * backup is assembled and applied here; the main process only sees an opaque
 * string inside the encrypted identity file. Files exported before the profile
 * had a part of its own carry it inside `settings`, and still restore it.
 */

export type BackupScope = 'profile' | 'servers' | 'settings';

export const BACKUP_FILE_EXTENSION = 'monkybackup';

interface ProfileBackup {
  nickname: string;
  avatar: string;
}

interface ServersBackup {
  saved: unknown;
  created: unknown;
  railLayout: unknown;
}

interface SettingsBackup {
  settings: unknown;
  /** Only in files from before `profile`. */
  nickname?: string;
  avatar?: string;
}

export interface MonkyBackup {
  kind: 'monky-backup';
  version: 1;
  createdAt: number;
  profile?: ProfileBackup;
  servers?: ServersBackup;
  settings?: SettingsBackup;
}

/**
 * Device ids only mean something on the machine that produced them, so they are
 * dropped on the way in: a restored backup falls back to the system default
 * instead of pointing at a microphone that does not exist here.
 */
const MACHINE_SPECIFIC_SETTINGS = [
  'selectedMicrophoneId', 'selectedSpeakerId', 'selectedCameraId', 'audioOutputDevices', 'mediaDeviceLabels',
] as const;

function readJson(key: string): unknown {
  try {
    const raw = accountStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function collectBackup(scopes: BackupScope[]): MonkyBackup {
  const backup: MonkyBackup = {
    kind: 'monky-backup',
    version: 1,
    createdAt: Date.now(),
  };

  if (scopes.includes('profile')) {
    backup.profile = {
      nickname: accountStorage.getItem('monky_nickname') || '',
      avatar: accountStorage.getItem('monky_avatar') || '',
    };
  }

  if (scopes.includes('servers')) {
    backup.servers = {
      saved: readJson('monky_saved_servers') ?? [],
      created: readJson('monky_created_servers') ?? [],
      railLayout: readJson('monky_rail_layout') ?? [],
    };
  }

  if (scopes.includes('settings')) {
    backup.settings = { settings: settingsStore.toBackup() };
  }

  return backup;
}

/** Rejects anything that is not one of our backups before it reaches storage. */
export function parseBackup(raw: string): MonkyBackup {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('invalid-json');
  }

  const candidate = parsed as Partial<MonkyBackup> | null;
  if (!candidate || candidate.kind !== 'monky-backup' || candidate.version !== 1) {
    throw new Error('invalid-backup');
  }
  if (!candidate.profile && !candidate.servers && !candidate.settings) {
    throw new Error('empty-backup');
  }

  return candidate as MonkyBackup;
}

/** The profile a backup carries, in its own part or, in older files, inside the settings. */
export function backupProfile(backup: MonkyBackup): ProfileBackup | null {
  const nickname = backup.profile?.nickname || backup.settings?.nickname || '';
  const avatar = backup.profile?.avatar || backup.settings?.avatar || '';
  return nickname || avatar ? { nickname, avatar } : null;
}

/** Which scopes a given backup actually carries, to offer only those when restoring. */
export function scopesInBackup(backup: MonkyBackup): BackupScope[] {
  const scopes: BackupScope[] = [];
  if (backupProfile(backup)) scopes.push('profile');
  if (backup.servers) scopes.push('servers');
  if (backup.settings) scopes.push('settings');
  return scopes;
}

function writeJson(key: string, value: unknown): void {
  try {
    accountStorage.setItem(key, JSON.stringify(value ?? null));
  } catch (error) {
    clientLog.warn('STORE', `Could not write ${key} while importing a backup`, {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Overwrites the chosen scopes and reloads the stores that read them. Returns
 * the scopes that were actually applied so the caller can report back.
 */
export function applyBackup(backup: MonkyBackup, scopes: BackupScope[]): BackupScope[] {
  const applied: BackupScope[] = [];

  if (scopes.includes('servers') && backup.servers) {
    writeJson('monky_saved_servers', backup.servers.saved ?? []);
    writeJson('monky_created_servers', backup.servers.created ?? []);
    writeJson('monky_rail_layout', backup.servers.railLayout ?? []);
    connectionStore.loadSavedServers();
    connectionStore.loadCreatedServers();
    connectionStore.loadRailLayout();
    applied.push('servers');
  }

  if (scopes.includes('settings') && backup.settings) {
    const incoming = { ...(backup.settings.settings as Record<string, unknown> | null ?? {}) };
    for (const key of MACHINE_SPECIFIC_SETTINGS) delete incoming[key];
    try {
      settingsStore.restore(incoming);
    } catch (error) {
      clientLog.warn('STORE', 'Could not restore the saved settings', {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    applied.push('settings');
  }

  const profile = scopes.includes('profile') ? backupProfile(backup) : null;
  if (profile) {
    try {
      if (profile.nickname) accountStorage.setItem('monky_nickname', profile.nickname);
      if (profile.avatar) accountStorage.setItem('monky_avatar', profile.avatar);
      applied.push('profile');
    } catch (error) {
      clientLog.warn('STORE', 'Could not restore the saved profile', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    connectionStore.loadUserProfile();
  }

  return applied;
}
