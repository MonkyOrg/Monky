import type { MobileDmStore } from '../app/directMessages';
import { personActions } from './friendActions';
import { Menu, MenuItem, type AnchorRect } from './Menu';

/** The person a menu was opened for and the row or button it opens next to. */
export interface PersonMenuTarget { peer: string; name: string; anchor: AnchorRect }

/** What can be done with someone, floating next to their row, for the lists of friends and conversations. */
export function PersonMenu({ dms, target, align, onClose, onConversation }: {
  dms: MobileDmStore;
  target: PersonMenuTarget | null;
  align?: 'start' | 'end';
  onClose: () => void;
  onConversation: (peer: string) => void;
}) {
  return (
    <Menu anchor={target?.anchor ?? null} align={align} onClose={onClose}>
      {target ? personActions(dms, target.peer, target.name, () => onConversation(target.peer)).actions.map(action => (
        <MenuItem key={action.key} icon={action.icon} label={action.label} danger={action.destructive}
          onPress={() => { onClose(); action.run(); }} />
      )) : null}
    </Menu>
  );
}
