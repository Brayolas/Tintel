import { useEffect, useState } from 'react';
import { loadAssetAsObjectUrl, peekAssetObjectUrl } from '../db/assetManager';

/**
 * Resuelve perezosamente una imagen o fondo PDF desde `inlineUrl` (si aun no fue externalizado)
 * o desde `assetId` mediante cache LRU de `ObjectURL` (`blob:...`).
 */
export function useResolvedAssetUrl(
  inlineUrl?: string | null,
  assetId?: string | null
): string | undefined {
  const [resolved, setResolved] = useState<string | undefined>(() => {
    if (inlineUrl) return inlineUrl;
    if (assetId) return peekAssetObjectUrl(assetId);
    return undefined;
  });

  useEffect(() => {
    if (inlineUrl) {
      setResolved(inlineUrl);
      return;
    }
    if (!assetId) {
      setResolved(undefined);
      return;
    }
    const cached = peekAssetObjectUrl(assetId);
    if (cached) {
      setResolved(cached);
      return;
    }
    let cancelled = false;
    loadAssetAsObjectUrl(assetId).then((url) => {
      if (!cancelled) {
        setResolved(url || undefined);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [inlineUrl, assetId]);

  return inlineUrl || resolved;
}
