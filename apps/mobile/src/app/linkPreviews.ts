import { useEffect, useState } from 'react';
import { LinkPreviewLoader, type LinkPreviewData } from '@monky/shared';
import MonkyNet from '../../modules/monky-net';
import { linkPageReader } from './linkPages';

const previews = new LinkPreviewLoader(linkPageReader(MonkyNet));

/** What a link's page says about itself: undefined while it is being read, null when it says nothing. */
export function useLinkPreview(url: string | null): LinkPreviewData | null | undefined {
  const [read, setRead] = useState<{ url: string; preview: LinkPreviewData | null } | null>(null);
  useEffect(() => {
    if (!url || previews.known(url) !== undefined) return undefined;
    let current = true;
    previews.load(url).catch(() => null).then(preview => { if (current) setRead({ url, preview }); });
    return () => { current = false; };
  }, [url]);
  if (!url) return null;
  return read?.url === url ? read.preview : previews.known(url);
}
