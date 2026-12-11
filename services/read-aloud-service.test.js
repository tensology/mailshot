import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    cleanupReadAloudAudio,
    deleteReadAloudRecording,
    getReadAloudAudioPath,
    splitSummaryForTts
} from './read-aloud-service.js';
import { randomBytes } from 'node:crypto';
import { runWithAccount } from './account-context.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ttsStorageDir = path.resolve(__dirname, '../storage/tts');

test('splitSummaryForTts chunks summaries without changing word order', () => {
    const summary = [
        'This email is about a long product update with several important details that should be spoken aloud.',
        'It includes follow-up actions, dates, deadlines, and enough extra explanatory text to require more than one chunk.',
        'The final sentence should still come after the earlier sentences.'
    ].join(' ');

    const chunks = splitSummaryForTts(summary, 120);

    assert.ok(chunks.length > 1);
    assert.ok(chunks.every((chunk) => chunk.length <= 120));
    assert.equal(chunks.join(' '), summary);
});

test('splitSummaryForTts splits long sentences at word boundaries where possible', () => {
    const summary = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron';
    const chunks = splitSummaryForTts(summary, 25);

    assert.deepEqual(chunks, [
        'alpha beta gamma delta',
        'epsilon zeta eta theta',
        'iota kappa lambda mu nu',
        'xi omicron'
    ]);
});

test('cleanupReadAloudAudio removes stale temporary render directories', () => {
    const tempDir = path.join(ttsStorageDir, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-test');
    fs.mkdirSync(tempDir, { recursive: true });
    fs.writeFileSync(path.join(tempDir, '000.wav'), 'partial audio');

    const staleDate = new Date(Date.now() - 20 * 60 * 1000);
    fs.utimesSync(path.join(tempDir, '000.wav'), staleDate, staleDate);
    fs.utimesSync(tempDir, staleDate, staleDate);

    cleanupReadAloudAudio();

    assert.equal(fs.existsSync(tempDir), false);
});

test('long explanations retain their final action through all speech chunks', () => {
    const summary = 'The project has several milestones, each requiring approval before the next stage. '.repeat(50) + 'Finally, send the signed approval by Friday.';
    const chunks = splitSummaryForTts(summary);
    assert.ok(chunks.length > 5);
    assert.equal(chunks.join(' '), summary);
    assert.ok(chunks.at(-1).endsWith('send the signed approval by Friday.'));
});

test('deleting a saved recording is scoped to its email and account', (t) => {
    const jobId = randomBytes(16).toString('hex');
    const audio = path.join(ttsStorageDir, `${jobId}.mp4`);
    const meta = path.join(ttsStorageDir, `${jobId}.json`);
    fs.mkdirSync(ttsStorageDir, { recursive: true });
    fs.writeFileSync(audio, 'sample');
    fs.writeFileSync(meta, JSON.stringify({ email_id: 'email-a', account_id: 'mailbox-a', render_version: 'tts-v4' }));
    t.after(() => [audio, meta].forEach(file => fs.rmSync(file, { force: true })));

    assert.equal(runWithAccount({ id: 'mailbox-b' }, () => deleteReadAloudRecording('email-a', jobId)), false);
    runWithAccount({ id: 'mailbox-a' }, () => {
        assert.equal(deleteReadAloudRecording('email-b', jobId), false);
        assert.equal(getReadAloudAudioPath(`${jobId}.mp4`), audio);
        assert.equal(deleteReadAloudRecording('email-a', jobId), true);
        assert.equal(getReadAloudAudioPath(`${jobId}.mp4`), null);
        assert.equal(deleteReadAloudRecording('email-a', jobId), false);
    });
});
