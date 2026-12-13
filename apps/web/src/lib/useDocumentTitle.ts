import { useEffect } from 'react';

const BRAND_TITLE = 'ZhenFlow · 帧流影院';

export function useDocumentTitle(pageTitle?: string | null) {
  useEffect(() => {
    const trimmed = pageTitle?.trim();
    document.title = trimmed ? `${trimmed} · ZhenFlow` : BRAND_TITLE;
    return () => {
      document.title = BRAND_TITLE;
    };
  }, [pageTitle]);
}
