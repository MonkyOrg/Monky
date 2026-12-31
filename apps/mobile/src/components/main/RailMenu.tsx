import {
  chatSoundChoices, collapseRailFolders, dissolveRailFolder, findRailFolder, groupRailServers, hasOpenRailFolder, markSessionRead,
  moveRailServer, railFolderOf, railSteps, resolveImageUrl, serverAddressKey, stepRailItem, type ChatSoundMode, type RailItem,
} from '@monky/client-core';
import { monky, type SavedServer } from '../../app/monky';
import { chatSoundOverride, setChatSoundOverride } from '../../app/preferences';
import { useDirectMessages } from '../../app/useDirectMessages';
import { t } from '../../i18n';
import { MenuDivider, MenuItem, MenuLabel } from '../Menu';
import type { IconName } from '../ui';
import { folderName, folderServers } from './railItems';
import { confirmDialog } from '../Dialog';

const CHAT_SOUND_ICONS: Record<ChatSoundMode, IconName> = {
  inherit: 'settings-backup-restore', all: 'notifications-active', mentions: 'alternate-email', none: 'notifications-off',
};

/** What a menu of the rail is about, and which of its lists is showing. */
export type RailMenuTarget = 'home' | { item: RailItem; sub?: 'notifications' | 'folder' };

const isUnread = (server: SavedServer): boolean => {
  const chat = monky.sessionFor(server)?.stores.chat;
  return !!chat && (chat.hasAnyUnread() || chat.hasAnyMention());
};

function markRead(servers: readonly SavedServer[]): void {
  for (const server of servers) {
    const session = monky.sessionFor(server);
    if (session && isUnread(server)) markSessionRead({ chat: session.stores.chat, client: session.client });
  }
}

/** The menus of the server rail: Home, one server or one folder. */
export function RailMenu({ target, onTarget, onClose, onJoin, onFolderSettings, onPicture }: {
  target: RailMenuTarget;
  /** Shows another list in this same menu. */
  onTarget: (target: RailMenuTarget) => void;
  onClose: () => void;
  onJoin: (server: SavedServer) => void;
  onFolderSettings: (folderId: string) => void;
  /** Opens the server's picture or banner large. */
  onPicture: (picture: { url: string; name: string }) => void;
}) {
  const dms = useDirectMessages(['changed']);
  const layout = monky.rail.layout;
  const run = (action: () => void) => () => { onClose(); action(); };

  const closeFolders = (
    <MenuItem icon="folder" label={t('serverRail.closeAllFolders')} disabledReason={hasOpenRailFolder(layout) ? undefined : t('rail.noOpenFolder')}
      onPress={run(() => monky.rail.update(collapseRailFolders))} />
  );
  if (target === 'home') {
    const servers = monky.servers();
    return (
      <>
        <MenuItem icon="mark-chat-read" label={t('serverRail.markAllDmsRead')} disabledReason={dms?.unreadTotal() ? undefined : t('server.allRead')}
          onPress={run(() => void dms?.markAllRead())} />
        <MenuItem icon="mark-chat-read" label={t('serverRail.markAllServersRead')}
          disabledReason={servers.some(isUnread) ? undefined : t('server.allRead')} onPress={run(() => markRead(servers))} />
        {closeFolders}
      </>
    );
  }

  const { item } = target;
  const steps = railSteps(layout, item);
  // The menu stays open, so an item goes several places with one hold.
  const moves = (
    <>
      <MenuItem icon="arrow-upward" label={t('rail.moveUp')} disabledReason={steps.up ? undefined : t('rail.alreadyFirst')}
        onPress={() => monky.rail.update(before => stepRailItem(before, item, -1))} />
      <MenuItem icon="arrow-downward" label={t('rail.moveDown')} disabledReason={steps.down ? undefined : t('rail.alreadyLast')}
        onPress={() => monky.rail.update(before => stepRailItem(before, item, 1))} />
    </>
  );
  if ('folderId' in item) {
    const folder = findRailFolder(layout, item.folderId);
    if (!folder) return null;
    const servers = folderServers(folder);
    return (
      <>
        <MenuItem icon="mark-chat-read" label={t('serverRail.markFolderRead')} disabledReason={servers.some(isUnread) ? undefined : t('server.allRead')}
          onPress={run(() => markRead(servers))} />
        <MenuDivider />
        {moves}
        <MenuDivider />
        <MenuItem icon="settings" label={t('serverRail.folderSettings')} onPress={run(() => onFolderSettings(folder.id))} />
        {closeFolders}
        <MenuItem icon="folder-off" label={t('serverRail.ungroupFolder')}
          onPress={run(() => monky.rail.update(before => dissolveRailFolder(before, folder.id)))} />
      </>
    );
  }

  const server = monky.findServer(item.server);
  if (!server) return null;
  const live = monky.sessionFor(server);
  const online = !!live && live.client.getStatus() !== 'DISCONNECTED';
  const serverId = live?.stores.server.serverDetails?.id;
  const baseUrl = live?.client.getHttpBaseUrl() ?? '';
  const iconUrl = live && resolveImageUrl(live.stores.server.serverDetails?.iconUrl, baseUrl);
  const bannerUrl = live && resolveImageUrl(live.community.snapshot?.settings.bannerUrl, baseUrl);
  const back = (label: string) => (
    <>
      <MenuItem icon="arrow-back" label={label} onPress={() => onTarget({ item })} />
      <MenuDivider />
    </>
  );
  if (target.sub === 'notifications' && serverId) {
    return (
      <>
        {back(t('serverRail.notifications'))}
        {chatSoundChoices('server').map(choice => (
          <MenuItem key={choice.mode} icon={CHAT_SOUND_ICONS[choice.mode]} label={choice.label}
            selected={chatSoundOverride('server', serverId) === choice.mode}
            onPress={run(() => setChatSoundOverride('server', serverId, choice.mode))} />
        ))}
      </>
    );
  }
  const current = railFolderOf(layout, server);
  const folders = layout.filter(node => node.type === 'folder');
  const loose = layout.flatMap(node => node.type === 'server' && serverAddressKey(node) !== serverAddressKey(server) ? monky.findServer(node) ?? [] : []);
  if (target.sub === 'folder') {
    return (
      <>
        {back(t('rail.addToFolder'))}
        {folders.map(folder => (
          <MenuItem key={folder.id} icon="folder" label={folderName(folder)} selected={folder.id === current?.id}
            onPress={run(() => { if (folder.id !== current?.id) monky.rail.update(before => moveRailServer(before, server, folder.id)); })} />
        ))}
        {loose.length ? <MenuLabel text={t('rail.newFolderWith')} /> : null}
        {loose.map(other => (
          <MenuItem key={serverAddressKey(other)} icon="create-new-folder" label={other.name}
            onPress={run(() => monky.rail.update(before => groupRailServers(before, other, server)?.layout ?? [...before]))} />
        ))}
      </>
    );
  }
  const muted = !!serverId && chatSoundOverride('server', serverId) === 'none';
  const favorite = monky.rail.isFavorite(server);
  const offlineReason = t('server.offline');
  const remove = async () => {
    if (await confirmDialog({
      title: t('home.removeTitle'), message: t('home.removeConfirm', { name: server.name }), confirm: t('common.remove'), destructive: true,
    })) monky.removeServer(server);
  };
  return (
    <>
      <MenuItem icon="login" label={t('connection.join')} disabledReason={online ? t('status.connected') : undefined} onPress={run(() => onJoin(server))} />
      <MenuItem icon="image" label={t('serverSettings.iconView')} disabledReason={iconUrl ? undefined : t(live ? 'serverSettings.iconEmpty' : 'community.bannerNeedsEntry')}
        onPress={run(() => { if (iconUrl) onPicture({ url: iconUrl, name: server.name }); })} />
      <MenuItem icon="panorama" label={t('community.bannerViewServer')} disabledReason={bannerUrl ? undefined : t(live ? 'community.bannerEmpty' : 'community.bannerNeedsEntry')}
        onPress={run(() => { if (bannerUrl) onPicture({ url: bannerUrl, name: t('community.banner') }); })} />
      <MenuItem icon="mark-chat-read" label={t('serverRail.markServerRead')}
        disabledReason={!live ? offlineReason : isUnread(server) ? undefined : t('server.allRead')} onPress={run(() => markRead([server]))} />
      <MenuItem icon={muted ? 'notifications-active' : 'notifications-off'} label={t(muted ? 'serverRail.unmute' : 'serverRail.mute')}
        disabledReason={serverId ? undefined : offlineReason}
        onPress={run(() => { if (serverId) setChatSoundOverride('server', serverId, muted ? 'inherit' : 'none'); })} />
      <MenuItem icon="notifications" label={t('serverRail.notifications')} submenu disabledReason={serverId ? undefined : offlineReason}
        onPress={() => onTarget({ item, sub: 'notifications' })} />
      <MenuDivider />
      <MenuItem icon={favorite ? 'star' : 'star-border'} label={t(favorite ? 'favorites.removeShort' : 'favorites.addShort')}
        onPress={run(() => monky.rail.toggleFavorite(server))} />
      {moves}
      <MenuItem icon="create-new-folder" label={t('rail.addToFolder')} submenu
        disabledReason={folders.length || loose.length ? undefined : t('rail.noOtherServer')} onPress={() => onTarget({ item, sub: 'folder' })} />
      <MenuItem icon="drive-file-move" label={t('main.removeFromFolder')} disabledReason={current ? undefined : t('rail.notInFolder')}
        onPress={run(() => monky.rail.update(before => moveRailServer(before, server, null)))} />
      <MenuDivider />
      <MenuItem icon="logout" label={t('server.leave')} disabledReason={online ? undefined : offlineReason}
        onPress={run(() => monky.disconnect(serverAddressKey(server)))} />
      <MenuItem icon="close" danger label={t('connection.removeFromSaved')} onPress={run(remove)} />
    </>
  );
}