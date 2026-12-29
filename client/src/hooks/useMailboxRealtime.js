import { useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { API_URL } from '../config/env';
import { requestMailboxCountsRefresh } from '../utils/emailListCache';
import { invalidateCachedThread } from '../utils/threadCache';

export const MAILBOX_REALTIME_EVENT = 'mailshot:realtime-change';

export const useMailboxRealtime = () => {
    const { token, activeAccountId, isAuthenticated } = useAuth();

    useEffect(() => {
        if (!isAuthenticated || !token || typeof window === 'undefined' || typeof EventSource === 'undefined') {
            return undefined;
        }

        const params = new URLSearchParams({ token });
        if (activeAccountId) {
            params.set('accountId', activeAccountId);
        }

        const url = `${API_URL}/emails/events?${params.toString()}`;
        const source = new EventSource(url);

        const onMailbox = (event) => {
            let detail = {};
            try {
                detail = JSON.parse(event.data || '{}');
            } catch {
                detail = {};
            }

            if (Array.isArray(detail.ids) && detail.ids.length) {
                invalidateCachedThread(detail.ids);
            }

            requestMailboxCountsRefresh();
            window.dispatchEvent(new CustomEvent(MAILBOX_REALTIME_EVENT, { detail }));
        };

        source.addEventListener('mailbox', onMailbox);

        return () => {
            source.removeEventListener('mailbox', onMailbox);
            source.close();
        };
    }, [isAuthenticated, token, activeAccountId]);
};
