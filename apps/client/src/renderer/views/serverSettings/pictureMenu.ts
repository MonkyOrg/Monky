import { t } from '../../i18n';
import type { ContextMenuItem } from '../ContextMenu';

export interface PictureMenuOptions {
  readonly labels: { readonly view: string; readonly change: string; readonly remove: string; readonly empty: string };
  readonly hasPicture: boolean;
  readonly canManage: boolean;
  readonly busy: boolean;
  readonly view: () => void;
  readonly change: () => void;
  readonly remove: () => void;
}

/** Everyone can look at the server's picture and banner; changing them is for who manages the server. */
export function pictureMenuItems(options: PictureMenuOptions): ContextMenuItem[] {
  const { labels, hasPicture, canManage, busy } = options;
  const manageHint = canManage ? undefined : t('serverSettings.manageOnly');
  const emptyHint = hasPicture ? undefined : labels.empty;
  return [
    { label: labels.view, icon: 'image', disabled: !hasPicture, hint: emptyHint, onClick: options.view },
    { label: labels.change, icon: 'photo_camera', disabled: !canManage || busy, hint: manageHint, onClick: options.change },
    {
      label: labels.remove, icon: 'delete', danger: true, disabled: !hasPicture || !canManage || busy,
      hint: manageHint ?? emptyHint, onClick: options.remove,
    },
  ];
}
