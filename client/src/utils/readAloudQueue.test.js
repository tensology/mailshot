import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getStoredRecordings, nextRecording, storeRecordings } from './readAloudQueue.js';

test('queue order waits for an earlier preparing recording and skips failed or played entries', () => {
    const items = [
        { emailId: 'first', status: 'ready' },
        { emailId: 'failed', status: 'error' },
        { emailId: 'second', status: 'preparing' },
        { emailId: 'third', status: 'ready' }
    ];
    assert.equal(nextRecording(items, 'first'), 'second');
    assert.equal(nextRecording(items, 'second'), 'third');
    assert.equal(nextRecording(items, 'third'), '');
    assert.equal(nextRecording(items.map(item => ({ ...item, played: item.emailId === 'second' })), 'first'), 'third');
});

test('restored queue preserves order and saved audio without storing the summary text', (t) => {
    const storage = new Map();
    const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
    Object.defineProperty(globalThis, 'sessionStorage', {
        configurable: true, value: { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) }
    });
    t.after(() => original
        ? Object.defineProperty(globalThis, 'sessionStorage', original)
        : Reflect.deleteProperty(globalThis, 'sessionStorage'));
    storeRecordings('mailbox-a', [
        { emailId: 'one', subject: 'First', status: 'preparing', job: { summary: 'Do not persist' } },
        { emailId: 'two', subject: 'Second', status: 'ready', played: true, job: { job_id: 'cached', audio_url: '/saved', summary: 'Do not persist' } }
    ]);
    assert.deepEqual(getStoredRecordings('mailbox-a'), [
        { emailId: 'one', subject: 'First', status: 'preparing' },
        { emailId: 'two', subject: 'Second', status: 'ready', played: true, job: { job_id: 'cached', audio_url: '/saved' } }
    ]);
    assert.deepEqual(getStoredRecordings('mailbox-b'), []);
});
