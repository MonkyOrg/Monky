import { linePrefixEdit, wrapTextEdit, type TextEdit, type TextSelection } from '@monky/client-core';
import { MarkdownInput } from './MarkdownInput';
import { ContextMenu } from './ContextMenu';
import { escapeHtml } from '../utils/html';
import { showAlert } from './Dialog';
import { editEditorLink } from './LinkPopover';
import { inlineFormats } from './MarkdownFormatting';
import { t } from '../i18n';

const actions = [
  ['bold', 'format_bold', 'chat.formatBold'],
  ['italic', 'format_italic', 'chat.formatItalic'],
  ['strike', 'format_strikethrough', 'chat.formatStrike'],
  ['bullet', 'format_list_bulleted', 'chat.formatBulletList'],
  ['numbered', 'format_list_numbered', 'chat.formatNumberedList'],
  ['heading', 'format_h1', 'chat.formatHeading'],
  ['quote', 'format_quote', 'chat.formatQuote'],
  ['inline-code', 'code', 'chat.formatInlineCode'],
  ['code', 'data_object', 'chat.codeBlockTitle'],
  ['link', 'link', 'chat.formatLink'],
  ['separator', 'horizontal_rule', 'chat.formatSeparator'],
] as const;

export function renderFormattingToolbar(): string {
  return `<div class="chat-format-panel" aria-hidden="true" inert><div class="chat-format-overflow">
    <div id="chat-format-toolbar" class="chat-format-toolbar" role="toolbar" aria-label="${t('chat.formatting')}">
      ${actions.map(([action, icon, label]) => `<button type="button" class="chat-format-button" data-format="${action}"
        ${action === 'bold' || action === 'italic' || action === 'strike' ? 'aria-pressed="false"' : ''}
        ${action === 'code' ? 'id="btn-code"' : ''} ${action === 'heading' ? 'aria-haspopup="menu" aria-expanded="false"' : ''}
        title="${escapeHtml(t(label))}" aria-label="${escapeHtml(t(label))}">
        <span class="material-symbols-outlined md-20" aria-hidden="true">${icon}</span></button>
        ${action === 'strike' || action === 'numbered' ? '<span class="chat-format-divider" role="separator" aria-orientation="vertical"></span>' : ''}`).join('')}
      <button type="button" class="chat-format-button chat-format-conceal" title="${escapeHtml(t('chat.concealToggle'))}" aria-label="${escapeHtml(t('chat.concealToggle'))}" aria-pressed="false" aria-controls="chat-conceal-panel">
        <span class="material-symbols-outlined md-20" aria-hidden="true">visibility_off</span></button>
    </div>
  </div></div>`;
}

export function bindFormattingToolbar(root: HTMLElement): () => void {
  const trigger = root.querySelector<HTMLButtonElement>('#btn-format');
  const panel = root.querySelector<HTMLElement>('.chat-format-panel');
  const toolbar = root.querySelector<HTMLElement>('#chat-format-toolbar');
  if (!trigger || !panel || !toolbar) return () => {};
  const headings = new ContextMenu();
  const lifetime = new AbortController();
  let lastInput: MarkdownInput | null = null;
  const input = () => lastInput?.isConnected && !lastInput.closest('[hidden], [inert]')
    ? lastInput : root.querySelector<MarkdownInput>('#chat-message-input');
  const syncFormats = () => {
    const flags = input()?.activeFormats ?? 0;
    for (const format of ['bold', 'italic', 'strike'] as const) {
      toolbar.querySelector(`[data-format="${format}"]`)?.setAttribute('aria-pressed', String(!!(flags & inlineFormats[format])));
    }
  };
  const setOpen = (open: boolean) => {
    trigger.setAttribute('aria-expanded', String(open));
    panel.setAttribute('aria-hidden', String(!open));
    panel.inert = !open;
    panel.classList.toggle('is-open', open);
    if (!open) headings.close();
  };
  const onToggle = () => setOpen(trigger.getAttribute('aria-expanded') !== 'true');
  const remember = (event: FocusEvent) => {
    const editor = event.target instanceof Element ? event.target.closest('monky-markdown-input') : null;
    if (editor instanceof MarkdownInput) lastInput = editor;
    syncFormats();
  };
  const apply = (editor: MarkdownInput, edit: (value: string, selection: TextSelection) => TextEdit) => {
    if (!editor.isConnected || editor.readOnly || editor.disabled) return;
    const { from, to, text, selection } = edit(editor.value, { start: editor.selectionStart, end: editor.selectionEnd });
    if (editor.maxLength >= 0 && editor.value.length - (to - from) + text.length > editor.maxLength) {
      void showAlert({ message: t('chat.messageTooLong', { max: editor.maxLength }), variant: 'danger' });
      return;
    }
    editor.insertText(text, from, to);
    editor.setSelectionRange(selection.start, selection.end);
    editor.focus();
  };
  const onClick = (event: MouseEvent) => {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-format]') : null;
    const editor = input();
    if (!button || button.disabled || !editor || editor.readOnly || editor.disabled) return;
    const action = button.dataset.format;
    if (action === 'code' && editor.id === 'chat-message-input') return;
    if (action === 'bold' || action === 'italic' || action === 'strike') {
      editor.toggleFormat(action);
      syncFormats();
    } else if (action === 'inline-code') {
      apply(editor, (value, selection) => wrapTextEdit(value, selection, '`'));
    } else if (action === 'heading') {
      const rect = button.getBoundingClientRect();
      headings.open(rect.left, rect.bottom, Array.from({ length: 6 }, (_, index) => ({
        label: `${t('chat.formatHeading')} ${index + 1}`,
        onClick: () => apply(editor, (value, selection) => linePrefixEdit(value, selection, 'heading', index + 1)),
      })), button);
    } else if (action === 'quote' || action === 'numbered' || action === 'bullet') {
      apply(editor, (value, selection) => linePrefixEdit(value, selection, action));
    } else if (action === 'link') {
      void editEditorLink(editor, button, lifetime.signal);
    } else if (action === 'code') {
      event.stopImmediatePropagation();
      editor.insertText(`\`\`\`\n${editor.value.slice(editor.selectionStart, editor.selectionEnd)}\n\`\`\``);
      editor.focus();
    } else if (action === 'separator') {
      editor.insertText('\n\n---\n\n');
      editor.focus();
    }
  };
  const keepSelection = (event: MouseEvent) => {
    if (event.target instanceof Element && event.target.closest('button')) event.preventDefault();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && trigger.getAttribute('aria-expanded') === 'true') {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      input()?.focus();
    }
    if (event.target instanceof Node && toolbar.contains(event.target) && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const buttons = Array.from(toolbar.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
      const index = buttons.findIndex(button => button === document.activeElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
        : (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    }
    const editor = input();
    if (!editor?.hasFocus || event.target instanceof HTMLTextAreaElement
      || !(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing || editor.readOnly) return;
    const format = event.key.toLowerCase() === 'b' ? 'bold' : event.key.toLowerCase() === 'i' ? 'italic' : null;
    if (format && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      editor.toggleFormat(format);
      syncFormats();
    }
  };
  trigger.addEventListener('click', onToggle);
  toolbar.addEventListener('mousedown', keepSelection);
  toolbar.addEventListener('click', onClick, true);
  root.addEventListener('focusin', remember);
  root.addEventListener('keydown', onKey, true);
  root.addEventListener('format-change', syncFormats);
  root.addEventListener('input', syncFormats);
  return () => {
    lifetime.abort();
    headings.close();
    trigger.removeEventListener('click', onToggle);
    toolbar.removeEventListener('mousedown', keepSelection);
    toolbar.removeEventListener('click', onClick, true);
    root.removeEventListener('focusin', remember);
    root.removeEventListener('keydown', onKey, true);
    root.removeEventListener('format-change', syncFormats);
    root.removeEventListener('input', syncFormats);
  };
}
