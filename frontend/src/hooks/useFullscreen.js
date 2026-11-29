import { useCallback, useEffect, useState } from 'react';

// Browser full screen (hides the address bar and tabs).
// Not available on iPhone Safari: there, "Add to Home Screen" gives the
// same result (see public/manifest.json). `supported` is false in that case
// so the button can be hidden.
export function useFullscreen() {
  const supported = typeof document !== 'undefined' && Boolean(document.fullscreenEnabled);
  const [isFullscreen, setIsFullscreen] = useState(() => Boolean(document.fullscreenElement));

  useEffect(() => {
    const onChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    } catch {
      // Refused (e.g. not allowed in this frame): nothing to do.
    }
  }, []);

  return { supported, isFullscreen, toggleFullscreen };
}
