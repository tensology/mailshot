import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { streamEmailSummary } from './ai-provider.js';
import { followReadAloudFile, renderFishAudioStream, speechSegments } from './read-aloud-stream.js';
import { splitSummaryForTts } from './read-aloud-service.js';

test('streamed summary starts speech early and excludes reasoning and metadata', async (t) => {
    const provider = new TransformStream();
    const writer = provider.writable.getWriter();
    const send = text => writer.write(new TextEncoder().encode(text));
    t.mock.method(globalThis, 'fetch', async (_url, options) => {
        assert.equal(JSON.parse(options.body).stream, true);
        return new Response(provider.readable, { headers: { 'Content-Type': 'text/event-stream' } });
    });
    const settings = { ai: { enabled: true, provider: 'openrouter', model: 'test', api_key: 'fixture' } };
    const summary = streamEmailSummary({ settings, prompt: 'Synthetic message' });
    const segments = speechSegments(summary, splitSummaryForTts, 1200);
    const first = segments.next();
    await send('data: {"choices":[{"delta":{"reasoning":"private reasoning"} }]}\r\n');
    await send('data: {"choices":[{"delta":{"content":"Opening sent');
    await send('ence. The remainder"}}]}\n\n');
    assert.deepEqual(await first, { value: 'Opening sentence.', done: false });
    const rest = segments.next();
    await send('data: {"choices":[{"delta":{"content":" comes later."},"finish_reason":"stop"}]}\n\n');
    await send('data: [DONE]\n\n');
    await writer.close();
    assert.deepEqual(await rest, { value: 'The remainder comes later.', done: false });
    assert.equal((await segments.next()).done, true);
});

test('live MP4 sends playable fragments before completion and survives the cache rename', { timeout: 10000 }, async (t) => {
    const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
    try {
        execFileSync(ffmpeg, ['-version'], { stdio: 'ignore' });
    } catch {
        return t.skip('FFmpeg is unavailable');
    }

    const dir = await mkdtemp(path.join(tmpdir(), 'mailshot-audio-test-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const job = {
        status: 'processing',
        streamPath: path.join(dir, 'partial.mp4'),
        filePath: path.join(dir, 'complete.mp4')
    };
    let sendRemainder;
    const wait = new Promise(resolve => { sendRemainder = resolve; });
    t.after(sendRemainder);
    const pcm = new Uint8Array(24000 * 2 * 4);
    t.mock.method(globalThis, 'fetch', async (_url, options) => {
        assert.equal(options.headers.model, 's2.1-pro-free');
        return new Response(new ReadableStream({
            start(controller) {
                controller.enqueue(pcm);
                wait.then(() => { controller.enqueue(pcm); controller.close(); });
            }
        }), { headers: { 'Content-Type': 'audio/pcm' } });
    });
    const signal = AbortSignal.timeout(7000);
    const render = renderFishAudioStream({
        output: job.streamPath, getSegments: () => ['Synthetic speech.'],
        config: { key: 'fixture', model: 's2.1-pro-free' }, ffmpeg
    }).then(async () => {
        await rename(job.streamPath, job.filePath);
        job.status = 'ready';
    });
    const chunks = [];
    try {
        for await (const chunk of followReadAloudFile(job, signal)) {
            chunks.push(chunk);
            if (Buffer.concat(chunks).includes('mdat') && job.status === 'processing') sendRemainder();
        }
        await render;
        assert.equal(job.status, 'ready');
        const audio = Buffer.concat(chunks);
        assert.ok(audio.includes('moov'));
        assert.ok(audio.includes('mdat'));
        assert.equal(audio.length, (await stat(job.filePath)).size);
    } finally {
        sendRemainder();
        await render;
    }
});
