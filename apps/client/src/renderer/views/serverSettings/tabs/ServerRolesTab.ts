import { EVERYONE_ROLE_ID, Permission, MessageType, type Role, type RoleUpdatePayload, type RolesListPayload, type UserSummary } from '@monky/shared';
import {
  canDeleteRole, changeMemberRole, describeRolePermissions, editableRole, isValidRoleName, memberRoleChangedMessage,
  roleCreateRequest, roleOrderRequests, rolePermissionItems, rolePermissionPayload,
} from '@monky/client-core';
import { serverStore } from '../../../stores/serverStore';
import { escapeHtml, html, trustedHtml, type SafeHtml } from '../../../utils/html';
import { bindSearchFields, renderSearchField, renderSwitch } from '../../../utils/formControls';
import { openModal } from '../../../utils/modalShell';
import { preserveViewState } from '../../../utils/preserveViewState';
import { removeOwnedSurfaces, showWithMotion } from '../../../utils/surfaceMotion';
import { t } from '../../../i18n';
import type { ServerSettingsContext } from '../ServerSettingsContext';
import { filterServerMembers, normalizeMemberQuery, renderMemberCard, renderServerMemberCards } from './ServerMembersTab';
import { ServerMemberMenu } from '../ServerMemberMenu';
import { ColorPicker } from '../../ColorPicker';
import { COLOR_PRESETS, isHexColor } from '../../../utils/colors';
import { ContextMenu } from '../../ContextMenu';
import { showConfirm } from '../../Dialog';
import { showSuccessToast } from '../../CopyToast';
import { renderSettingsCard, renderSettingsSection } from '../../settings/settingsLayout';
import '../../channelSettings.css';

interface RoleDialog {
  element: HTMLElement;
  signal: AbortSignal;
  close: (immediate?: boolean) => void;
}

export class ServerRolesTab {
  private draggedRoleId: string | null = null;
  private root: HTMLElement | null = null;
  private context: ServerSettingsContext | null = null;
  private cleanup: Array<() => void> = [];
  private stateSignature = '';
  private membersSignature = '';
  private dirtyName = false;
  private submittedName = '';
  private editor: RoleDialog | null = null;
  private memberPicker: RoleDialog | null = null;
  private readonly roleMenu = new ContextMenu();
  private readonly memberMenu = new ServerMemberMenu();
  private roleDeletion: { roleId: string; controller: AbortController } | null = null;
  private readonly colorPicker = new ColorPicker({ id: 'role-editor-color', label: 'roles.roleColor' });

  public renderHtml(): string {
    return html`${renderSettingsSection({
      id: 'role-badges', label: t('roles.badgesSection'), icon: 'sell',
      content: html`<fieldset class="server-settings-fieldset" data-server-permission="${Permission.MANAGE_SERVER}">${renderSettingsCard({
        item: true, icon: 'visibility', title: t('roles.badgeVisibility'), titleId: 'role-badges-title', description: t('roles.badgeVisibilityDesc'),
        control: renderSwitch({ id: 'checkbox-show-role-badges', labelledBy: 'role-badges-title',
          checked: serverStore.serverDetails?.showRoleBadgesToEveryone !== false }),
      })}</fieldset>`,
    })}${renderSettingsSection({
      id: 'roles', label: t('roles.rolesList'), icon: 'admin_panel_settings', description: t('roles.dragReorderHint'),
      content: html`<fieldset class="server-settings-fieldset" data-server-permission="${Permission.MANAGE_ROLES}">
        <div class="settings-group-list" id="roles-list">${trustedHtml(this.renderRoleCards())}</div>
        <div class="settings-group-actions"><button type="button" id="btn-role-create-new" class="btn btn-primary">
          <span class="material-symbols-outlined md-16" aria-hidden="true">add</span>${t('roles.createRole')}</button></div>
      </fieldset>`,
    })}`.toString();
  }

  private renderEditorHtml(everyone = false): string {
    return `
          <p class="role-dialog-hint">${t(everyone ? 'roles.everyoneHint' : 'serverSettings.roleImmediateHint')}</p>
          <input type="hidden" id="role-editor-id">
          <div style="display: flex; gap: 8px; flex-wrap: wrap; border-bottom: 1px solid var(--border-color); padding-bottom: 6px;">
            ${everyone ? '' : `<button type="button" class="role-editor-tab-btn active" data-role-editor-tab="general">${t('roles.generalTab')}</button>`}
            <button type="button" class="role-editor-tab-btn${everyone ? ' active' : ''}" data-role-editor-tab="permissions">${t('roles.permissionsTab')}</button>
            ${everyone ? '' : `<button type="button" class="role-editor-tab-btn" data-role-editor-tab="members">${t('roles.membersTab')}</button>`}
          </div>
          ${everyone ? '' : `<div id="role-editor-tab-general" class="role-editor-tab-panel" style="gap: 12px;">
            <div class="form-group" style="margin-bottom: 0;">
              <label for="role-editor-name">${t('roles.roleName')}</label>
              <input id="role-editor-name" type="text" maxlength="32" placeholder="${t('roles.roleNamePlaceholder')}">
            </div>
            <div style="display: flex; flex-direction: column; gap: 8px;">
              <label for="role-editor-color" style="font-size: 12px; font-weight: 600; color: var(--text-primary);">${t('roles.roleColor')}</label>
              <div style="font-size: var(--font-option-hint); color: var(--text-muted);">${t('roles.colorPaletteHint')}</div>
              ${this.colorPicker.renderHtml(COLOR_PRESETS[0])}
            </div>
            <div class="settings-switch-row" style="padding: 10px 12px; border: 1px solid var(--border-color); border-radius: var(--radius-md); background: var(--bg-secondary);">
              <div style="min-width: 0;">
                <div style="font-size: 12px; font-weight: 600; color: var(--text-primary);">${t('roles.autoAssign')}</div>
                <div style="font-size: var(--font-option-hint); color: var(--text-muted); margin-top: 2px;">${t('roles.autoAssignEditorHint')}</div>
              </div>
              ${renderSwitch({ id: 'role-editor-is-default', label: t('roles.autoAssign'), checked: false })}
            </div>
            <section class="role-delete-section" hidden>
              <div>
                <h3>${t('roles.deleteRole')}</h3>
                <p class="role-dialog-hint">${t('roles.deleteHint')}</p>
              </div>
              <button type="button" id="btn-role-delete" class="btn btn-danger">${t('roles.deleteRole')}</button>
            </section>
          </div>`}
          <div id="role-editor-tab-permissions" data-settings-section="role-permissions" data-settings-label="${escapeHtml(t('roles.permissionsTab'))}" class="role-editor-tab-panel" style="gap: 10px;" ${everyone ? '' : 'hidden'}>
            ${everyone || (this.context?.store ?? serverStore).roleModel === 'legacy' ? ''
              : `<p class="role-dialog-hint" data-role-permission-hint>${t('roles.permissionSwitchesHint')}</p>`}
            ${this.renderPermissionSwitches()}
          </div>
          ${everyone ? '' : `<div id="role-editor-tab-members" data-settings-section="role-members" data-settings-label="${escapeHtml(t('roles.membersTab'))}" class="role-editor-tab-panel" style="gap: 10px;" hidden>
            <div id="role-editor-members-panel">${this.renderRoleMembersEditorPanel()}</div>
          </div>`}
    `;
  }

  /** Ids of the roles in the order they are listed, highest first; Everyone never moves. */
  private roleOrder(): string[] {
    return (this.context?.store ?? serverStore).getVisibleRoles().sort((a, b) => b.position - a.position).map(role => role.id);
  }

  private roleMenuButton(roleId: string, name: string): SafeHtml {
    return html`<button type="button" class="btn btn-secondary" data-role-menu="${roleId}"
      aria-label="${t('roles.roleActions', { name })}" data-tooltip="${t('common.moreOptions')}" aria-haspopup="menu" aria-expanded="false">
      <span class="material-symbols-outlined md-18" aria-hidden="true">more_horiz</span></button>`;
  }

  /** Everyone first, fixed; then each role from the highest, dragged (or moved from its menu) to reorder. */
  private renderRoleCards(): string {
    const store = this.context?.store ?? serverStore;
    const roles = store.getVisibleRoles().sort((a, b) => b.position - a.position);
    const members = store.getAllMembersInDisplayOrder().filter(member => !member.isBot);
    return html`${renderSettingsCard({
      item: true, media: html`<span class="material-symbols-outlined md-18" aria-hidden="true">groups</span>`,
      title: t('roles.everyone'), description: t('roles.everyoneSummary'),
      control: this.roleMenuButton(EVERYONE_ROLE_ID, t('roles.everyone')),
      attributes: html`data-role-id="${EVERYONE_ROLE_ID}"`,
    })}${roles.map((role) => renderSettingsCard({
      item: true,
      media: html`<span class="role-option-dot"${isHexColor(role.color) ? html` style="--role-color: ${role.color};"` : null}></span>`,
      title: role.name,
      badges: role.isDefault ? html`<span class="member-badge-you">${t('roles.autoBadge')}</span>` : null,
      description: `${this.describeRolePermissions(role)} · ${t('serverSettings.membersCount', {
        count: members.filter((member) => store.getUserRoleIds(member.id).includes(role.id)).length,
      })}`,
      control: this.roleMenuButton(role.id, role.name),
      attributes: html`data-role-id="${role.id}" draggable="true"`,
    }))}`.toString();
  }

  private describeRolePermissions(role: Role): string {
    return describeRolePermissions(role, (this.context?.store ?? serverStore).serverDetails?.protocol?.features);
  }

  private permissionPayload(roleId: string, role: Role, permissions: number): RoleUpdatePayload {
    return rolePermissionPayload(roleId, role, permissions, (this.context?.store ?? serverStore).roleModel);
  }

  private permissionItems(): Array<{ key: Permission; label: string; description: string }> {
    const store = this.context?.store ?? serverStore;
    return rolePermissionItems(store.serverDetails?.protocol?.features)
      .map(item => ({ key: item.bit, label: t(item.label), description: t(item.description) }));
  }

  /** Everyone is the base; a role switch grants on top of it and never takes anything away. */
  private renderPermissionSwitches(): string {
    return this.permissionItems().map((item) => `
      <div class="settings-switch-row" style="padding: 10px 12px; border: 1px solid var(--border-color); border-radius: var(--radius-md); background: var(--bg-secondary);">
        <div style="min-width: 0;">
          <div style="font-size: 12px; font-weight: 600; color: var(--text-primary);">${item.label}</div>
          <div style="font-size: var(--font-option-hint); color: var(--text-muted); margin-top: 2px;">${item.description}</div>
        </div>
        ${renderSwitch({ className: 'role-permission-switch', label: item.label, checked: false, attributes: html`data-permission="${item.key}"` })}
      </div>
    `).join('');
  }

  public renderRoleMembersEditorPanel(roleId?: string): string {
    if (!roleId) return html`<p class="settings-group-empty">${t('roles.membersTabHint')}</p>`.toString();
    return html`
      <div class="role-members-heading">
        <p class="role-dialog-hint">${t('roles.membersEditorHint')}</p>
        <button type="button" id="btn-role-add-members" class="btn btn-primary">${t('roles.addMembers')}</button>
      </div>
      ${this.renderMemberList(roleId, false)}
    `.toString();
  }

  /** The people who have the role, or with `adding` those who could get it. */
  private roleMembers(roleId: string, adding: boolean): UserSummary[] {
    const store = this.context?.store ?? serverStore;
    return store.getAllMembersInDisplayOrder().filter(member =>
      !member.isBot && store.getUserRoleIds(member.id).includes(roleId) !== adding);
  }

  /** A searchable list of member cards; a refresh redraws only the cards, keeping the search as typed. */
  private renderMemberList(roleId: string, adding: boolean): SafeHtml {
    const total = this.roleMembers(roleId, adding).length;
    const searchId = adding ? 'role-add-members-search' : 'role-members-search';
    return html`<div class="role-members" data-role-members>
      ${renderSearchField({ id: searchId, label: t('roles.searchMembersPlaceholder'), controls: `${searchId}-list` })}
      <p class="settings-group-desc" data-role-members-count role="status" aria-live="polite">${t('roles.membersShown', { shown: total, total })}</p>
      <div class="settings-group-list" id="${searchId}-list" data-role-members-list>${this.renderMemberCards(roleId, adding)}</div>
      <p class="settings-group-empty" data-role-members-empty${total ? html` hidden` : null}>${
        t(adding ? 'roles.noAvailableMembers' : 'roles.noAssignedMembers')}</p>
    </div>`;
  }

  private renderMemberCards(roleId: string, adding: boolean): SafeHtml {
    const store = this.context?.store ?? serverStore;
    return html`${this.roleMembers(roleId, adding).map((member) => renderMemberCard(store, member, {
      control: html`<button type="button" class="btn ${adding ? 'btn-secondary' : 'btn-danger'} role-member-action"
        data-role-member-action="${adding ? 'add' : 'remove'}" data-user-id="${member.id}" data-role-id="${roleId}"
        aria-label="${t(adding ? 'roles.addMemberLabel' : 'roles.removeMemberLabel', { name: member.nickname })}">${
        t(adding ? 'roles.addMember' : 'roles.removeMember')}</button>`,
    }))}`;
  }

  private animateRoleRowsWhile(list: HTMLElement, mutate: () => void): void {
    const rows = Array.from(list.querySelectorAll<HTMLElement>('[data-role-id][draggable="true"]'));
    const previousTops = new Map(rows.map((row) => [row, row.getBoundingClientRect().top]));

    mutate();

    rows.forEach((row) => {
      const previousTop = previousTops.get(row);
      if (previousTop === undefined) return;
      const delta = previousTop - row.getBoundingClientRect().top;
      if (Math.abs(delta) < 1) return;

      row.style.transition = 'none';
      row.style.transform = `translateY(${delta}px)`;
      requestAnimationFrame(() => {
        row.style.transition = 'transform 0.18s ease';
        row.style.transform = '';
      });
    });
  }

  public attachEvents(container: HTMLElement, context: ServerSettingsContext): void {
    this.detachEvents();
    this.root = container;
    this.context = context;
    const controller = new AbortController();
    this.cleanup.push(() => controller.abort());
    const options = { signal: controller.signal };
    this.attachControls(container, context, controller.signal);
    const list = container.querySelector<HTMLElement>('#roles-list');
    const draggable = '[data-role-id][draggable="true"]';
    let previousOrder: string[] = [];
    const order = () => [...(list?.querySelectorAll<HTMLElement>(draggable) ?? [])].map((card) => card.dataset.roleId ?? '');
    container.addEventListener('dragstart', (event) => {
      const card = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>(draggable) : null;
      if (!card || !list?.contains(card)) return;
      if (!context.isCurrent() || !context.store.hasPermission(Permission.MANAGE_ROLES) || context.operations.isPending('role-order')) {
        event.preventDefault();
        return;
      }
      this.draggedRoleId = card.dataset.roleId ?? null;
      previousOrder = order();
      card.classList.add('role-card-dragging');
      event.dataTransfer?.setData('text/plain', this.draggedRoleId ?? '');
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    }, options);
    container.addEventListener('dragover', (event) => {
      const card = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>(draggable) : null;
      if (!list || !card || !list.contains(card) || !this.draggedRoleId) return;
      const dragged = [...list.querySelectorAll<HTMLElement>(draggable)].find((item) => item.dataset.roleId === this.draggedRoleId);
      if (!dragged || dragged === card) return;
      event.preventDefault();
      const rect = card.getBoundingClientRect();
      const reference = event.clientY > rect.top + rect.height / 2 ? card.nextElementSibling : card;
      if (reference !== dragged) this.animateRoleRowsWhile(list, () => list.insertBefore(dragged, reference));
    }, options);
    container.addEventListener('drop', (event) => { if (this.draggedRoleId) event.preventDefault(); }, options);
    container.addEventListener('dragend', () => {
      if (!this.draggedRoleId) return;
      this.draggedRoleId = null;
      container.querySelector('.role-card-dragging')?.classList.remove('role-card-dragging');
      const ordered = order();
      if (ordered.join() === previousOrder.join()) {
        this.stateSignature = '';
        this.refreshState();
        return;
      }
      this.applyRoleOrder(context, ordered);
    }, options);
    this.refreshState();
  }

  /** Saves the order the list shows now; until every position is acknowledged, the list keeps it as shown. */
  private applyRoleOrder(context: ServerSettingsContext, ordered: readonly string[]): void {
    this.stateSignature = '';
    this.membersSignature = '';
    void context.operations.run('role-order', t('roles.rolesList'), Permission.MANAGE_ROLES, async () => {
      for (const request of roleOrderRequests(ordered)) {
        await context.request<RolesListPayload>(request, Permission.MANAGE_ROLES);
      }
    });
  }

  /** Moves a role one place up or down, the way to reorder without dragging (touch, keyboard). */
  private moveRole(roleId: string, delta: -1 | 1): void {
    const context = this.context;
    const list = this.root?.querySelector<HTMLElement>('#roles-list');
    if (!context?.isCurrent() || !list || !context.store.hasPermission(Permission.MANAGE_ROLES)
      || context.operations.isPending('role-order')) return;
    const ordered = this.roleOrder();
    const index = ordered.indexOf(roleId);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= ordered.length) return;
    [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
    const card = list.querySelector<HTMLElement>(`[data-role-id="${CSS.escape(roleId)}"]`);
    const neighbor = list.querySelector<HTMLElement>(`[data-role-id="${CSS.escape(ordered[index])}"]`);
    if (card && neighbor) {
      // The neighbor moves around the card, so a focused menu button stays in the document and keeps the focus.
      this.animateRoleRowsWhile(list, () => list.insertBefore(neighbor, delta < 0 ? card.nextElementSibling : card));
    }
    this.applyRoleOrder(context, ordered);
  }

  private attachControls(container: HTMLElement, context: ServerSettingsContext, signal: AbortSignal): void {
    const options = { signal };
    container.addEventListener('click', (event) => {
      if (!(event.target instanceof HTMLElement) || !context.isCurrent()) return;
      const target = event.target.closest<HTMLButtonElement>('button');
      if (!target || target.matches(':disabled')) return;
      if (target.id === 'btn-role-create-new') this.openEditor();
      else if (target.id === 'btn-role-save') this.createRole();
      else if (target.id === 'btn-role-delete') {
        const roleId = this.editorRoleId();
        if (roleId) this.deleteRole(roleId);
      } else if (target.dataset.roleMenu) this.openRoleMenu(target, target.dataset.roleMenu);
      else if (target.dataset.roleEditorTab) {
        const tab = target.dataset.roleEditorTab;
        container.querySelectorAll<HTMLButtonElement>('.role-editor-tab-btn').forEach((button) => button.classList.toggle('active', button === target));
        // A tab swap fades only, like every other settings tab.
        container.querySelectorAll<HTMLElement>('.role-editor-tab-panel').forEach((panel) => {
          const visible = panel.id === `role-editor-tab-${tab}`;
          if (visible && panel.hidden) showWithMotion(panel, 'view');
          else if (!visible) panel.hidden = true;
        });
      } else if (target.id === 'btn-role-add-members') {
        this.openMemberPicker();
      } else if (target.dataset.roleMemberAction && target.dataset.roleId && target.dataset.userId) {
        this.assignRole(target.dataset.userId, target.dataset.roleId, target.dataset.roleMemberAction === 'add');
      } else if (target.classList.contains('member-actions-trigger')) {
        if (target.dataset.userId) {
          this.memberMenu.open(target, target.dataset.userId, context, (userId, roleId, assign) => this.assignRole(userId, roleId, assign));
        }
      }
    }, options);
    bindSearchFields(container, signal);
    container.addEventListener('input', (event) => {
      if (!(event.target instanceof HTMLInputElement)) return;
      const members = event.target.closest<HTMLElement>('[data-role-members]');
      if (members && event.target.classList.contains('search-field-input')) {
        this.filterMemberRows(members, event.target.value);
      } else if (event.target.id === 'server-members-search') {
        this.memberMenu.close();
        filterServerMembers(container);
      }
    }, options);
    container.addEventListener('change', (event) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || input.matches(':disabled')) return;
      const roleId = this.editorRoleId();
      if (roleId && input.id === 'role-editor-is-default') {
        const isDefault = input.checked;
        this.updateRole(roleId, () => ({ roleId, isDefault }));
      } else if (roleId && input.classList.contains('role-permission-switch')) {
        const bit = Number(input.dataset.permission);
        const enabled = input.checked;
        this.updateRole(roleId, (role) =>
          this.permissionPayload(roleId, role, enabled ? role.permissions | bit : role.permissions & ~bit));
      }
    }, options);
  }

  public detachEvents(): void {
    this.roleDeletion?.controller.abort();
    this.memberMenu.dispose();
    this.roleMenu.close();
    this.editor?.close(true);
    for (const dispose of this.cleanup) dispose();
    this.cleanup = [];
    this.colorPicker.cleanup();
    this.root = null;
    this.context = null;
    this.stateSignature = '';
    this.draggedRoleId = null;
    this.dirtyName = false;
    this.submittedName = '';
  }

  private canDeleteRole(role: Role): boolean {
    return canDeleteRole(this.context?.store ?? serverStore, role);
  }

  private openRoleMenu(anchor: HTMLButtonElement, roleId: string): void {
    const context = this.context;
    const role = this.getEditorRole(roleId);
    if (!context?.isCurrent() || !role || !context.store.hasPermission(Permission.MANAGE_ROLES)) return;
    if (this.roleMenu.isOpenFor(anchor)) {
      this.roleMenu.close();
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const order = this.roleOrder();
    const index = order.indexOf(roleId);
    const ordering = context.operations.isPending('role-order');
    this.roleMenu.open(rect.right, rect.bottom + 6, [
      { label: t('roles.editRole'), icon: 'edit', onClick: () => this.openEditor(role) },
      ...(roleId === EVERYONE_ROLE_ID ? [] : [
        { label: t('categories.moveUp'), icon: 'arrow_upward', disabled: index <= 0 || ordering, onClick: () => this.moveRole(roleId, -1) },
        { label: t('categories.moveDown'), icon: 'arrow_downward', disabled: index < 0 || index >= order.length - 1 || ordering,
          onClick: () => this.moveRole(roleId, 1) },
        { label: t('roles.deleteRole'), icon: 'delete', danger: true,
          disabled: !this.canDeleteRole(role) || context.operations.pendingCount > 0,
          onClick: () => this.deleteRole(roleId) },
      ]),
    ], anchor);
  }

  private deleteRole(roleId: string): void {
    const context = this.context;
    if (!context || this.roleDeletion || context.operations.pendingCount) return;
    const deletion = { roleId, controller: new AbortController() };
    this.roleDeletion = deletion;
    void context.operations.run(`role:${roleId}`, t('roles.deleteRole'), Permission.MANAGE_ROLES, async () => {
      const role = context.store.getRole(roleId);
      if (!role) throw new Error(t('serverSettings.roleUnavailable'));
      if (!this.canDeleteRole(role)) throw new Error(t('protocolError.permissionDenied'));
      const confirmed = await showConfirm({
        title: t('roles.deleteRole'),
        message: t('roles.deleteConfirm', { name: role.name }),
        confirmLabel: t('roles.deleteRole'), variant: 'danger', focusCancel: true,
        signal: deletion.controller.signal,
      });
      if (!confirmed) return;
      const latest = context.store.getRole(roleId);
      if (!latest) throw new Error(t('serverSettings.roleUnavailable'));
      if (!this.canDeleteRole(latest)) throw new Error(t('protocolError.permissionDenied'));
      await context.request<RolesListPayload>([MessageType.ROLE_DELETE, { roleId }], Permission.MANAGE_ROLES);
    }).then(() => {
      if (this.roleDeletion === deletion) this.roleDeletion = null;
    });
  }

  private editorRoleId(): string {
    return this.editor?.element.querySelector<HTMLInputElement>('#role-editor-id')?.value ?? '';
  }

  private getEditorRole(roleId: string): Role | undefined {
    return editableRole(this.context?.store ?? serverStore, roleId);
  }

  public finishEditing(): void {
    const name = this.editor?.element.querySelector<HTMLInputElement>('#role-editor-name');
    if (this.dirtyName) name?.dispatchEvent(new Event('change', { bubbles: true }));
  }

  private openEditor(role?: Role): void {
    const context = this.context;
    if (!this.root || !context?.isCurrent() || !context.store.hasPermission(Permission.MANAGE_ROLES) || this.editor) return;
    this.editor = this.openDialog('role-editor-title', role ? t('roles.editorEditTitle', { name: role.name }) : t('roles.editorNewTitle'),
      this.renderEditorHtml(role?.id === EVERYONE_ROLE_ID),
      `<button type="button" id="btn-role-save" class="btn btn-primary">${t('roles.createRole')}</button>
       ${role ? `<button type="button" class="btn btn-secondary" data-role-dialog-close data-modal-close>${t('common.done')}</button>` : ''}`,
      () => {
        this.memberPicker?.close(true);
        this.colorPicker.cleanup();
        this.editor = null;
        this.dirtyName = false;
        return this.root?.querySelector<HTMLElement>(role ? `[data-role-menu="${CSS.escape(role.id)}"]` : '#btn-role-create-new');
      });
    const root = this.editor.element;
    root.dataset.roleEditor = '';
    const options = { signal: this.editor.signal };
    this.attachControls(root, context, this.editor.signal);
    if (role?.id === EVERYONE_ROLE_ID) {
      root.querySelector<HTMLInputElement>('#role-editor-id')!.value = role.id;
      this.refreshState();
      root.querySelector<HTMLInputElement>('.role-permission-switch')?.focus({ preventScroll: true });
      return;
    }
    this.colorPicker.attachEvents(root, color => {
      const roleId = this.editorRoleId();
      if (roleId) this.updateRole(roleId, () => ({ roleId, color }));
      this.syncColor(color);
    });
    const id = root.querySelector<HTMLInputElement>('#role-editor-id');
    const name = root.querySelector<HTMLInputElement>('#role-editor-name');
    if (!id || !name) return;
    id.value = role?.id ?? '';
    name.value = role?.name ?? '';
    this.submittedName = name.value;
    this.dirtyName = false;
    const commitName = () => {
      const roleId = this.editorRoleId();
      if (!roleId) return;
      this.dirtyName = false;
      if (name.value === this.submittedName) return;
      this.submittedName = name.value;
      const nextName = name.value.trim();
      this.updateRole(roleId, () => ({ roleId, name: nextName }));
    };
    name.addEventListener('blur', commitName, options);
    name.addEventListener('change', commitName, options);
    name.addEventListener('input', () => { this.dirtyName = true; }, options);
    name.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); commitName(); name.blur(); }
    }, options);
    const auto = root.querySelector<HTMLInputElement>('#role-editor-is-default');
    if (auto) auto.checked = role?.isDefault ?? false;
    this.syncColor(role?.color ?? COLOR_PRESETS[0]);
    root.querySelectorAll<HTMLInputElement>('.role-permission-switch').forEach((input) => {
      input.checked = Boolean((role?.permissions ?? 0) & Number(input.dataset.permission));
    });
    const panel = root.querySelector('#role-editor-members-panel');
    if (panel) panel.innerHTML = this.renderRoleMembersEditorPanel(role?.id);
    this.membersSignature = '';
    root.querySelector<HTMLButtonElement>('[data-role-editor-tab="general"]')?.click();
    this.refreshState();
    name.focus({ preventScroll: true });
  }

  private openDialog(titleId: string, title: string, content: string, actions: string, onClose: () => HTMLElement | null | undefined | void): RoleDialog {
    const shell = openModal({
      card: `<section class="modal-card role-dialog-card" aria-labelledby="${titleId}">
      <header class="modal-header"><h2 class="modal-title" id="${titleId}">${escapeHtml(title)}</h2>
        <button type="button" class="modal-close-btn" data-role-dialog-close data-modal-close aria-label="${t('common.close')}">&times;</button></header>
      <fieldset class="role-dialog-body">${content}</fieldset>
      <span class="role-dialog-status" role="status" aria-live="polite"></span>
      <footer class="modal-footer">${actions}</footer>
    </section>`,
      initialFocus: false,
      // A revoked session or permission closes at once; otherwise the edits being applied hold the dialog.
      canClose: (reason) => {
        if (reason === 'session') return true;
        this.finishEditing();
        return !this.context?.operations.pendingCount;
      },
      onClose: (reason) => {
        const focus = onClose();
        if (reason !== 'session') focus?.focus({ preventScroll: true });
      },
    });
    return {
      element: shell.element,
      signal: shell.signal,
      close: (immediate = false) => { shell.close(immediate ? 'session' : 'api', immediate); },
    };
  }

  private openMemberPicker(): void {
    const roleId = this.editorRoleId();
    const context = this.context;
    if (!roleId || !context?.isCurrent() || this.memberPicker || !context.store.hasPermission(Permission.MANAGE_ROLES)) return;
    this.memberPicker = this.openDialog('role-add-members-title', t('roles.addMembers'),
      `<p class="role-dialog-hint">${t('roles.addMembersHint')}</p>
       <div data-role-candidates>${this.renderMemberList(roleId, true)}</div>`,
      `<button type="button" class="btn btn-secondary" data-role-dialog-close data-modal-close>${t('common.done')}</button>`, () => {
        this.memberPicker = null;
        return this.editor?.element.querySelector<HTMLElement>('#btn-role-add-members');
      });
    this.memberPicker.element.dataset.roleMemberPicker = '';
    this.attachControls(this.memberPicker.element, context, this.memberPicker.signal);
    this.refreshState();
    this.memberPicker.element.querySelector<HTMLInputElement>('#role-add-members-search')?.focus({ preventScroll: true });
  }

  private syncColor(color: string): void {
    this.colorPicker.setValue(color);
  }

  private updateRole(roleId: string, patch: (role: Role) => RoleUpdatePayload): void {
    const context = this.context;
    if (!context) return;
    void context.operations.run(`role:${roleId}`, t('roles.rolesList'), Permission.MANAGE_ROLES, async () => {
      const role = this.getEditorRole(roleId);
      if (!role) throw new Error(t('serverSettings.roleUnavailable'));
      const payload = patch(role);
      if (payload.name !== undefined && !isValidRoleName(payload.name)) {
        throw new Error(t('serverSettings.roleNameInvalid'));
      }
      await context.request<RolesListPayload>([MessageType.ROLE_UPDATE, payload], Permission.MANAGE_ROLES);
    });
  }

  private createRole(): void {
    const context = this.context;
    const editor = this.editor;
    const root = editor?.element;
    if (!context || !root || this.editorRoleId() || context.operations.isPending('role-create')) return;
    const name = root.querySelector<HTMLInputElement>('#role-editor-name')?.value.trim() ?? '';
    const color = root.querySelector<HTMLButtonElement>('#role-editor-color')?.value ?? COLOR_PRESETS[0];
    const isDefault = Boolean(root.querySelector<HTMLInputElement>('#role-editor-is-default')?.checked);
    let permissions = 0;
    root.querySelectorAll<HTMLInputElement>('.role-permission-switch:checked').forEach((input) => { permissions |= Number(input.dataset.permission); });
    void context.operations.run('role-create', t('roles.createRole'), Permission.MANAGE_ROLES, async () => {
      if (!isValidRoleName(name)) throw new Error(t('serverSettings.roleNameInvalid'));
      await context.request<RolesListPayload>(roleCreateRequest({ name, color, isDefault, permissions }, context.store.roleModel), Permission.MANAGE_ROLES);
    }).then(result => {
      if (result.ok && context.isCurrent() && this.editor === editor) editor?.close();
    });
  }

  private assignRole(userId: string, roleId: string, assign: boolean): void {
    const context = this.context;
    if (!context || context.operations.isPending(`assignment:${userId}:${roleId}`)) return;
    void context.operations.run(`assignment:${userId}:${roleId}`, t('roles.assignedColumn'), Permission.MANAGE_ROLES,
      () => changeMemberRole(
        (...message) => context.request<RolesListPayload>(message, Permission.MANAGE_ROLES),
        context.store, userId, roleId, assign,
      )).then(result => {
      if (result.ok && context.isCurrent()) showSuccessToast(memberRoleChangedMessage(assign, result.value));
    });
  }

  public refreshState(): void {
    const root = this.root;
    const context = this.context;
    if (!root || !context) return;
    this.memberMenu.refresh(context);
    if (!context.isCurrent()) {
      this.roleDeletion?.controller.abort();
      this.roleMenu.close();
      this.memberMenu.close();
      removeOwnedSurfaces(root);
      this.editor?.close(true);
      return;
    }
    const { store, operations } = context;
    if (!store.hasPermission(Permission.MANAGE_ROLES)) {
      this.roleDeletion?.controller.abort();
      this.roleMenu.close();
      this.editor?.close(true);
    }
    if (this.roleDeletion) {
      const deletingRole = store.getRole(this.roleDeletion.roleId);
      if (!deletingRole || !this.canDeleteRole(deletingRole)) this.roleDeletion.controller.abort();
    }
    const signature = JSON.stringify([store.ownerId, store.myPermissions, store.everyonePermissions, store.roles,
      store.userRoles, store.serverDetails?.protocol?.features, store.serverDetails?.members, [...store.knownMembers]]);
    if (signature !== this.stateSignature && !this.draggedRoleId && !operations.isPending('role-order')) {
      this.stateSignature = signature;
      this.roleMenu.close();
      this.memberMenu.close();
      const roles = root.querySelector<HTMLElement>('#roles-list');
      if (roles) {
        preserveViewState(roles, () => { roles.innerHTML = this.renderRoleCards(); },
          { scroller: null, itemKeys: ['data-role-id'], fallback: () => root.querySelector<HTMLElement>('#btn-role-create-new') });
      }
      const members = root.querySelector<HTMLElement>('#server-members-list');
      if (members) {
        preserveViewState(members, () => { members.innerHTML = renderServerMemberCards(store); },
          { scroller: null, itemKeys: ['data-member-id'], fallback: () => root.querySelector<HTMLElement>('#server-members-search') });
        filterServerMembers(root);
      }
    }
    const roleId = this.editorRoleId();
    const role = roleId ? this.getEditorRole(roleId) : undefined;
    const creating = operations.isPending('role-create');
    const pendingRole = operations.isPending(`role:${roleId}`);
    if (roleId && !role) this.editor?.close(true);
    const editor = this.editor?.element;
    if (!editor) return;
    for (const dialog of [this.editor, this.memberPicker]) {
      if (!dialog) continue;
      dialog.element.querySelectorAll<HTMLButtonElement>('[data-role-dialog-close]').forEach(button => {
        button.disabled = operations.pendingCount > 0;
      });
      const body = dialog.element.querySelector<HTMLFieldSetElement>('.role-dialog-body');
      if (body) body.disabled = creating;
      dialog.element.querySelector('.role-dialog-card')?.setAttribute('aria-busy', String(operations.pendingCount > 0));
      const status = dialog.element.querySelector('.role-dialog-status');
      if (status) status.textContent = operations.pendingCount
        ? t('serverSettings.applying', { count: operations.pendingCount }) : '';
    }
    const memberSignature = `${roleId}:${signature}`;
    if (role && roleId !== EVERYONE_ROLE_ID && this.membersSignature !== memberSignature) {
      this.refreshMembers(editor, roleId, false);
      if (this.memberPicker) this.refreshMembers(this.memberPicker.element, roleId, true);
      this.membersSignature = memberSignature;
    }
    const save = editor.querySelector<HTMLButtonElement>('#btn-role-save');
    if (save) { save.hidden = Boolean(roleId); save.disabled = creating; }
    const remove = editor.querySelector<HTMLButtonElement>('#btn-role-delete');
    if (remove) {
      const section = remove.closest<HTMLElement>('.role-delete-section');
      if (section) section.hidden = !roleId;
      remove.disabled = !role || operations.pendingCount > 0 || !this.canDeleteRole(role);
    }
    editor.querySelectorAll<HTMLInputElement | HTMLButtonElement>('#role-editor-name, #role-editor-is-default, .role-permission-switch').forEach((input) => {
      input.disabled = creating;
    });
    this.colorPicker.setDisabled(creating || !store.hasPermission(Permission.MANAGE_ROLES));
    if (role && !pendingRole) {
      const name = editor.querySelector<HTMLInputElement>('#role-editor-name');
      if (name && !this.dirtyName) { name.value = role.name; this.submittedName = name.value; }
      const auto = editor.querySelector<HTMLInputElement>('#role-editor-is-default');
      if (auto) auto.checked = role.isDefault;
      this.syncColor(role.color ?? COLOR_PRESETS[0]);
      editor.querySelectorAll<HTMLInputElement>('.role-permission-switch').forEach((input) => {
        input.checked = Boolean(role.permissions & Number(input.dataset.permission));
      });
      const title = editor.querySelector('#role-editor-title');
      if (title) title.textContent = t('roles.editorEditTitle', { name: role.name });
    }
    for (const dialog of [this.editor, this.memberPicker]) {
      dialog?.element.querySelectorAll<HTMLButtonElement>('.role-member-action').forEach(button => {
        const pending = operations.isPending(`assignment:${button.dataset.userId}:${roleId}`);
        button.disabled = pending;
        button.setAttribute('aria-busy', String(pending));
      });
    }
  }

  /** Redraws the member cards of a dialog's list, keeping its search, the focused card and the dialog's scroll. */
  private refreshMembers(container: HTMLElement, roleId: string, adding: boolean): void {
    const members = container.querySelector<HTMLElement>('[data-role-members]');
    const list = members?.querySelector<HTMLElement>('[data-role-members-list]');
    const search = members?.querySelector<HTMLInputElement>('.search-field-input');
    if (!members || !list) return;
    const scroll = container.querySelector('.role-dialog-body');
    const scrollTop = scroll?.scrollTop ?? 0;
    preserveViewState(list, () => { list.innerHTML = this.renderMemberCards(roleId, adding).toString(); },
      { scroller: null, itemKeys: ['data-member-id'], fallback: () => search ?? null });
    this.filterMemberRows(members, search?.value ?? '');
    if (scroll) scroll.scrollTop = scrollTop;
  }

  private filterMemberRows(container: HTMLElement, query: string): void {
    const term = normalizeMemberQuery(query);
    const rows = [...container.querySelectorAll<HTMLElement>('[data-role-members-list] [data-member-name]')];
    let shown = 0;
    rows.forEach((row) => {
      const matches = !term || normalizeMemberQuery(row.dataset.memberName ?? '').includes(term);
      row.hidden = !matches;
      if (matches) shown += 1;
    });

    const counter = container.querySelector('[data-role-members-count]');
    if (counter) {
      counter.textContent = t('roles.membersShown', { shown, total: rows.length });
    }
    const empty = container.querySelector<HTMLElement>('[data-role-members-empty]');
    if (empty) {
      empty.hidden = shown > 0;
      empty.textContent = t(rows.length ? 'roles.noMatchingMembers'
        : container.closest('[data-role-member-picker]') ? 'roles.noAvailableMembers' : 'roles.noAssignedMembers');
    }
  }
}
