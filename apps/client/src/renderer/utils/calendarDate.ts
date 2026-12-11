import { formatCalendarValue } from '@monky/client-core';

export function dateFieldValue(input: HTMLInputElement): string {
  return input.dataset.datePicker !== undefined ? input.dataset.dateValue ?? '' : input.value;
}

export function setDateFieldValue(input: HTMLInputElement, value: string, locale: string): void {
  if (input.dataset.datePicker === undefined) {
    input.value = value;
    return;
  }
  input.dataset.dateValue = value;
  input.value = formatCalendarValue(value, locale);
}

