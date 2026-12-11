import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { open } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';

const SAMPLE_RATE = 24000;
const FISH_URL = 'https://api.fish.audio/v1/tts';

export async function* speechSegments(deltas, split, maxChars) {
    let pending = '';
    let spoken = false;
    for await (const delta of deltas) {
        pending += delta;
        if (!spoken) {
            // Start from a complete opening sentence, or a short phrase if it is long.
            const sentence = pending.match(/^\s*.*?[.!?…。？！](?=\s)/s)?.[0];
            const boundary = sentence && sentence.length <= 240
                ? sentence.length
                : pending.length >= 240 ? pending.lastIndexOf(' ', 240) : -1;
            if (boundary > 0) {
                spoken = true;
                yield pending.slice(0, boundary).trim();
                pending = pending.slice(boundary);
            }
        }
        if (pending.length > maxChars * 2) {
            const segments = split(pending, maxChars);
            const hold = segments.pop();
            // Keep the last segment because its final word may still be streaming.
            for (const segment of segments) yield segment;
            pending = hold + (pending.match(/\s+$/)?.[0] || '');
        }
    }
    yield* split(pending, maxChars);
}

async function* fishPcm(segments, config, signal) {
    for await (const text of segments) {
        const response = await fetch(FISH_URL, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${config.key}`,
                'Content-Type': 'application/json',
                model: config.model
            },
            body: JSON.stringify({
                text,
                format: 'pcm',
                sample_rate: SAMPLE_RATE,
                latency: 'balanced',
                normalize: true,
                ...(config.voice ? { reference_id: config.voice } : {})
            }),
            signal: AbortSignal.any([signal, AbortSignal.timeout(60000)])
        });
        if (!response.ok || !response.headers.get('content-type')?.includes('audio/pcm')) {
            await response.body?.cancel();
            throw new Error(`Fish Audio did not return streaming audio (HTTP ${response.status}).`);
        }
        let bytes = 0;
        for await (const chunk of response.body) {
            bytes += chunk.length;
            yield chunk;
        }
        if (!bytes || bytes % 2) throw new Error('Fish Audio returned incomplete PCM audio.');
    }
}

export const renderFishAudioStream = async ({ output, getSegments, config, ffmpeg }) => {
    const signal = AbortSignal.timeout(8 * 60 * 1000);
    const file = fs.openSync(output, 'wx');
    let encoder;
    try {
        encoder = spawn(ffmpeg, [
            '-hide_banner', '-loglevel', 'error', '-probesize', '32', '-analyzeduration', '0',
            '-f', 's16le', '-ar', String(SAMPLE_RATE), '-ac', '1', '-i', 'pipe:0',
            '-c:a', 'aac', '-b:a', '48k', '-f', 'mp4',
            '-movflags', 'empty_moov+default_base_moof', '-frag_duration', '500000',
            '-flush_packets', '1', 'pipe:1'
        ], { stdio: ['pipe', file, 'ignore'], signal });
    } finally {
        fs.closeSync(file);
    }
    const exited = once(encoder, 'close');
    try {
        const [, [code]] = await Promise.all([
            pipeline(fishPcm(getSegments(signal), config, signal), encoder.stdin, { signal }),
            exited
        ]);
        if (code !== 0) throw new Error('Could not encode live read-aloud audio.');
    } finally {
        if (encoder.exitCode === null) encoder.kill();
    }
};

// An open descriptor keeps the same stream readable when the completed file is renamed.
export async function* followReadAloudFile(job, signal) {
    let file;
    let offset = 0;
    try {
        while (!signal.aborted) {
            if (job.status === 'error') throw new Error('Read-aloud audio generation failed.');
            const complete = job.status === 'ready';
            if (!file) {
                file = await open(complete ? job.filePath : job.streamPath).catch(async error => {
                    if (error.code !== 'ENOENT') throw error;
                    return open(job.filePath).catch(fallbackError => {
                        if (fallbackError.code !== 'ENOENT') throw fallbackError;
                        return null;
                    });
                });
            }
            if (file) {
                const data = Buffer.allocUnsafe(32 * 1024);
                const { bytesRead } = await file.read(data, 0, data.length, offset);
                if (bytesRead) {
                    offset += bytesRead;
                    yield data.subarray(0, bytesRead);
                    continue;
                }
            }
            if (complete) {
                if (!offset) throw new Error('Read-aloud audio is empty.');
                return;
            }
            await delay(100, undefined, { signal });
        }
    } finally {
        await file?.close();
    }
}
