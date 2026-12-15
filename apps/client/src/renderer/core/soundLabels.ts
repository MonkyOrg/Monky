import type { AppSoundKey } from '@monky/shared';
import { SOUND_LABEL_KEYS, type CoreTextKey } from '@monky/client-core';
import { t } from '../i18n';

export { SOUND_LABEL_KEYS };

/**
 * Rótulos dos efeitos sonoros, resolvidos no idioma ativo a cada chamada (#16)
 * — por isso é uma função, e não um objeto constante.
 */
export function getSoundLabels(): Record<AppSoundKey, string> {
  const labels: Record<AppSoundKey, string> = { ...SOUND_LABEL_KEYS };
  for (const [key, label] of Object.entries(SOUND_LABEL_KEYS) as Array<[AppSoundKey, CoreTextKey]>) labels[key] = t(label);
  return labels;
}
