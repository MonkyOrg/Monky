import { useEffect, useState } from 'react';
import { formatElapsed } from '@monky/client-core';

/** A clock counting from `startedAt`, ticking while its component is mounted; null without a start. */
export function useElapsed(startedAt: number | undefined): string | null {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (startedAt === undefined) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [startedAt]);
  return startedAt === undefined ? null : formatElapsed(startedAt, now);
}
