import API_GMAIL from '../services/api';
import { API_URLS } from '../services/api.urls';

const MAX_CACHED_THREADS = 80;
const THREAD_TTL_MS = 5 * 60 * 1000;

const threadCache = new Map();
const inFlightPrefetches = new Map();

const touchEntry = (id, entry) => {
    threadCache.delete(id);
    threadCache.set(id, entry);
    if (threadCache.size > MAX_CACHED_THREADS) {
        const oldestKey = threadCache.keys().next().value;
        threadCache.delete(oldestKey);
    }
};

export const getCachedThread = (id) => {
    const key = String(id || '');
    if (!key) {
        return null;
    }

    const entry = threadCache.get(key);
    if (!entry) {
        return null;
    }

    if (Date.now() - entry.savedAt > THREAD_TTL_MS) {
        threadCache.delete(key);
        return null;
    }

    touchEntry(key, entry);
    return entry.messages;
};

export const setCachedThread = (id, messages) => {
    const key = String(id || '');
    if (!key || !Array.isArray(messages) || !messages.length) {
        return;
    }

    const entry = { messages, savedAt: Date.now() };
    touchEntry(key, entry);

    // Also index by every message ID in the thread so any message opens instantly.
    for (const msg of messages) {
        const msgId = String(msg?._id || '');
        if (msgId && msgId !== key) {
            touchEntry(msgId, entry);
        }
    }
};

export const invalidateCachedThread = (ids = []) => {
    const list = Array.isArray(ids) ? ids : [ids];
    for (const rawId of list) {
        const key = String(rawId || '');
        if (key) {
            threadCache.delete(key);
        }
    }
};

export const clearThreadCache = () => {
    threadCache.clear();
    inFlightPrefetches.clear();
};

export const prefetchThread = (id) => {
    const key = String(id || '');
    if (!key || getCachedThread(key) || inFlightPrefetches.has(key)) {
        return inFlightPrefetches.get(key) || null;
    }

    const promise = API_GMAIL(API_URLS.getEmailThread, { prefetch: 'true' }, `${key}/thread`)
        .then((response) => {
            const messages = Array.isArray(response?.data) ? response.data : [];
            if (messages.length) {
                setCachedThread(key, messages);
            }
            return messages;
        })
        .catch(() => null)
        .finally(() => {
            inFlightPrefetches.delete(key);
        });

    inFlightPrefetches.set(key, promise);
    return promise;
};

export const prefetchThreadsBatch = (ids = [], maxCount = 5) => {
    const targets = (Array.isArray(ids) ? ids : [])
        .map(String)
        .filter((id) => id && !getCachedThread(id) && !inFlightPrefetches.has(id))
        .slice(0, maxCount);

    if (!targets.length) {
        return;
    }

    const run = () => {
        // Stagger lightly so we don't compete with primary interactive requests.
        targets.forEach((id, idx) => {
            setTimeout(() => {
                prefetchThread(id);
            }, idx * 120);
        });
    };

    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(run, { timeout: 1500 });
    } else {
        setTimeout(run, 250);
    }
};
