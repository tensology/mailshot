import { getSession } from './auth-store.js';
import { isAuthConfigured } from './auth-config.js';
import { getActiveAccount } from './account-context.js';
import { getDefaultAccountId } from './accounts-config.js';

const COUNTS_CACHE_TTL_MS = 15_000;
const countsCache = new Map();
const sseClients = new Map();

const resolveAccountKey = (accountId) => (
    String(accountId || getActiveAccount()?.id || getDefaultAccountId() || '__default__')
);

export const getCachedMailboxCounts = (accountId) => {
    const key = resolveAccountKey(accountId);
    const entry = countsCache.get(key);
    if (!entry) {
        return null;
    }
    if (Date.now() - entry.savedAt > COUNTS_CACHE_TTL_MS) {
        countsCache.delete(key);
        return null;
    }
    return entry.value;
};

export const setCachedMailboxCounts = (value, accountId) => {
    const key = resolveAccountKey(accountId);
    countsCache.set(key, { value, savedAt: Date.now() });
};

export const invalidateMailboxCounts = (accountId) => {
    if (!accountId) {
        countsCache.delete(resolveAccountKey());
        return;
    }
    countsCache.delete(String(accountId));
};

export const clearAllMailboxCountsCache = () => {
    countsCache.clear();
};

export const emitMailboxChange = ({
    accountId,
    kind = 'update',
    ids = [],
    synced = 0
} = {}) => {
    const key = resolveAccountKey(accountId);
    countsCache.delete(key);

    if (!sseClients.size) {
        return;
    }

    const frame = `event: mailbox\ndata: ${JSON.stringify({
        type: 'mailbox:changed',
        accountId: key,
        kind,
        ids: Array.isArray(ids) ? ids.map(String) : [],
        synced: Number(synced) || 0,
        ts: Date.now()
    })}\n\n`;

    for (const [res, meta] of sseClients.entries()) {
        if (res.writableEnded || res.destroyed) {
            sseClients.delete(res);
            continue;
        }
        if (meta.accountId && meta.accountId !== key) {
            continue;
        }
        try {
            res.write(frame);
        } catch {
            sseClients.delete(res);
        }
    }
};

const extractToken = (req) => {
    const authHeader = String(req.get?.('authorization') || '');
    if (authHeader.toLowerCase().startsWith('bearer ')) {
        return authHeader.slice(7).trim();
    }
    return String(req.query?.token || '').trim();
};

export const streamMailboxEvents = (req, res) => {
    const token = extractToken(req);
    const session = token ? getSession(token) : null;
    if (!isAuthConfigured() || !session) {
        return res.status(401).json('Unauthorized');
    }

    const accountId = String(req.query?.accountId || req.get?.('x-mailshot-account') || getDefaultAccountId() || '__default__');

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    res.write(`event: hello\ndata: ${JSON.stringify({ accountId, ts: Date.now() })}\n\n`);

    const heartbeat = setInterval(() => {
        if (res.writableEnded || res.destroyed) {
            clearInterval(heartbeat);
            sseClients.delete(res);
            return;
        }
        try {
            res.write(': ping\n\n');
        } catch {
            clearInterval(heartbeat);
            sseClients.delete(res);
        }
    }, 25_000);
    heartbeat.unref?.();

    sseClients.set(res, { username: session.username, accountId, heartbeat });

    const cleanup = () => {
        clearInterval(heartbeat);
        sseClients.delete(res);
    };

    req.on('close', cleanup);
    req.on('error', cleanup);
    res.on('close', cleanup);
    return undefined;
};

export const mailboxRealtimeClientCount = () => sseClients.size;
