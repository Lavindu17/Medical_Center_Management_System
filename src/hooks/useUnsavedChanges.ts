import { useEffect } from 'react';

/**
 * While `dirty` is true, closing the tab, reloading or typing another address asks the browser to confirm first, so edits
 * are not lost by accident. (Browsers show their own wording; it cannot be customised.) Nothing happens when `dirty` is false.
 */
export function useUnsavedChanges(dirty: boolean) {
    useEffect(() => {
        if (!dirty) return;
        const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, [dirty]);
}
