import test from 'node:test';
import assert from 'node:assert/strict';
import {
    getCachedMailboxCounts,
    setCachedMailboxCounts,
    emitMailboxChange,
    clearAllMailboxCountsCache
} from './mailbox-events.js';
import { createMailboxRepository } from './mailbox-repository.js';

test('mailbox counts cache stores per-account counts and invalidates on emitMailboxChange', () => {
    clearAllMailboxCountsCache();
    assert.equal(getCachedMailboxCounts('acct-a'), null);

    setCachedMailboxCounts({ inbox_unread: 4 }, 'acct-a');
    assert.deepEqual(getCachedMailboxCounts('acct-a'), { inbox_unread: 4 });
    assert.equal(getCachedMailboxCounts('acct-b'), null);

    emitMailboxChange({ accountId: 'acct-a', kind: 'read', ids: ['1'] });
    assert.equal(getCachedMailboxCounts('acct-a'), null);
});

test('repository.listPage uses SQL pagination without selecting raw body or body_html', async () => {
    const calls = [];
    const repository = createMailboxRepository({
        pool: {
            query: async (text, values) => {
                calls.push({ text, values });
                return {
                    rows: [{
                        id: 'email-1',
                        type: 'inbox',
                        subject: 'Re: Invoice',
                        from_address: 'a@example.com',
                        to_address: 'b@example.com',
                        date_value: '2026-12-29T07:00:00.000Z',
                        read: false,
                        starred: true,
                        bin: false,
                        archived: false,
                        spam: false,
                        in_inbox: true,
                        labels: ['work'],
                        references_json: [],
                        preview_text: 'Invoice attached',
                        thread_count: 3,
                        thread_ids: ['email-1', 'email-0'],
                        total_count: 42,
                        attachments: []
                    }]
                };
            }
        }
    });

    const page = await repository.listPage({ type: 'inbox', in_inbox: true }, { page: 2, limit: 25, compact: true });
    assert.equal(calls.length, 1);
    assert.match(calls[0].text, /LIMIT \$\d+ OFFSET \$\d+/i);
    assert.doesNotMatch(calls[0].text, /SELECT\s+e\.\*/i);
    assert.equal(page.total, 42);
    assert.equal(page.page, 2);
    assert.equal(page.total_pages, 2);
    assert.equal(page.emails[0].preview, 'Invoice attached');
    assert.equal(page.emails[0].thread_count, 3);
    assert.deepEqual(page.emails[0].thread_ids, ['email-1', 'email-0']);
});

test('repository.countSystemUnread computes all 9 folder unread counts in one query', async () => {
    const calls = [];
    const repository = createMailboxRepository({
        pool: {
            query: async (text) => {
                calls.push(text);
                return {
                    rows: [{
                        inbox: 5,
                        starred: 2,
                        snoozed: 1,
                        sent: 0,
                        drafts: 1,
                        bin: 3,
                        spam: 4,
                        allmail: 8,
                        archived: 3
                    }]
                };
            }
        }
    });

    const counts = await repository.countSystemUnread();
    assert.equal(calls.length, 1);
    assert.match(calls[0], /COUNT\(\*\)\s+FILTER/i);
    assert.equal(counts.inbox, 5);
    assert.equal(counts.allmail, 8);
    assert.equal(counts.archived, 3);
});
