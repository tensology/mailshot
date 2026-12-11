import { useEffect, useRef } from 'react';

const openModals = [];
let previousOverflow;

export const useModalKeyboard = (open, onClose, priority = 0) => {
    const closeRef = useRef(onClose);
    closeRef.current = onClose;
    const entry = useRef({ priority });

    useEffect(() => {
        if (!open) return undefined;
        const modal = entry.current;
        if (!openModals.length) {
            previousOverflow = document.body.style.overflow;
            document.body.style.overflow = 'hidden';
        }
        openModals.push(modal);
        const onKeyDown = (event) => {
            if (event.key !== 'Escape' || event.defaultPrevented) return;
            const top = openModals.reduce((above, candidate) => candidate.priority >= above.priority ? candidate : above);
            if (top !== modal) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            if (!event.repeat) closeRef.current();
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => {
            window.removeEventListener('keydown', onKeyDown, true);
            openModals.splice(openModals.indexOf(modal), 1);
            if (!openModals.length) document.body.style.overflow = previousOverflow;
        };
    }, [open]);
};
