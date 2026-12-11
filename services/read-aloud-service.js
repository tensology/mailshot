import crypto from 'crypto';
import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { fileURLToPath } from 'url';
import { streamEmailSummary, summarizeEmailWithSettings, summaryModelKey } from './ai-provider.js';
import { buildSummaryPrompt, getStoredEmailSummary, safePersistEmailReadAloudFields } from './email-summary-service.js';
import { getSettings } from './settings-store.js';
import { hasSummaryProviderConfigured } from './ai-provider.js';
import { getActiveAccountId } from './account-context.js';
import { followReadAloudFile, renderFishAudioStream, speechSegments } from './read-aloud-stream.js';
import {
    getEmailLogContext,
    getErrorLogContext,
    logPipelineEvent
} from './pipeline-logger.js';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STORAGE_DIR = path.resolve(__dirname, '../storage/tts');
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const AUDIO_EXTENSION = 'ogg';
const STREAM_EXTENSION = 'mp4';
const MODEL_ID = process.env.KOKORO_MODEL_ID || 'onnx-community/Kokoro-82M-v1.0-ONNX';
const KOKORO_DTYPE = process.env.KOKORO_DTYPE || 'q8';
const KOKORO_DEVICE = process.env.KOKORO_DEVICE || 'cpu';
const KOKORO_DEFAULT_VOICE = process.env.KOKORO_VOICE || 'af_heart';
const FFMPEG_PATH = process.env.FFMPEG_PATH || 'ffmpeg';
const OGG_BITRATE = process.env.KOKORO_OGG_BITRATE || '48k';
const TTS_RENDER_VERSION = 'tts-v4';
const TTS_CHUNK_MAX_CHARS = 280;
const FISHAUDIO_CHUNK_MAX_CHARS = 1200;
const FISHAUDIO_API = 'https://api.fish.audio/v1/tts';
const FISHAUDIO_DEFAULT_MODEL = 's2.1-pro-free';

const jobs = new Map();
let kokoroModelPromise = null;
let cleanupTimer = null;

const ensureStorageDir = () => {
    fs.mkdirSync(STORAGE_DIR, { recursive: true });
};

const hashValue = (value = '') => crypto.createHash('sha1').update(String(value)).digest('hex').slice(0, 32);

const getKokoroVoice = (settings = {}) => (
    String(settings.tts?.voice || KOKORO_DEFAULT_VOICE || 'af_heart').trim() || 'af_heart'
);

const getFishAudioConfig = (settings = {}) => ({
    key: String(settings.tts?.fishaudio_key || '').trim(),
    voice: String(settings.tts?.fishaudio_voice || '').trim(),
    model: String(settings.tts?.fishaudio_model || FISHAUDIO_DEFAULT_MODEL).trim() || FISHAUDIO_DEFAULT_MODEL
});

const isFishAudioEnabled = (settings = {}) => (
    String(settings.tts?.provider || '').trim() === 'fishaudio' && Boolean(getFishAudioConfig(settings).key)
);

const synthesizeFishAudio = async ({ text, config }) => {
    const body = {
        text: String(text || '').trim(),
        format: 'wav',
        normalize: true,
        latency: 'normal',
        sample_rate: 44100,
        prosody: { speed: 1.0 }
    };
    if (!body.text) {
        throw new Error('Fish Audio TTS requires text');
    }
    if (config.voice) {
        body.reference_id = config.voice;
    }

    const response = await fetch(FISHAUDIO_API, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${config.key}`,
            'Content-Type': 'application/json',
            model: config.model
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60000)
    });

    if (!response.ok) {
        const detail = (await response.text().catch(() => '')).slice(0, 200);
        throw new Error(`Fish Audio TTS failed (HTTP ${response.status})${detail ? `: ${detail}` : ''}`);
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    if (!buffer.length) {
        throw new Error('Fish Audio TTS returned no audio');
    }
    return buffer;
};

const getCacheKey = (email, settings, { legacy = false } = {}) => hashValue(JSON.stringify({
    version: TTS_RENDER_VERSION,
    ...(!legacy && isFishAudioEnabled(settings) && getActiveAccountId() ? { account: getActiveAccountId() } : {}),
    id: String(email._id || ''),
    subject: email.subject || '',
    body: email.body || email.body_html || '',
    provider: settings.ai?.provider || '',
    model: settings.ai?.model || '',
    tts_provider: settings.tts?.provider || 'kokoro',
    voice: getKokoroVoice(settings),
    fish_voice: settings.tts?.fishaudio_voice || '',
    fish_model: settings.tts?.fishaudio_model || ''
}));

const getEmailIndexPath = (emailId) => path.join(STORAGE_DIR, `email-${hashValue(String(emailId || ''))}.json`);

const rememberEmailCache = (emailId, cacheKey, summary = '') => {
    if (!emailId || !cacheKey) {
        return;
    }

    fs.writeFileSync(getEmailIndexPath(emailId), JSON.stringify({
        cache_key: cacheKey,
        summary,
        updated_at: new Date().toISOString()
    }));
};

const getCachedJobForEmailId = (emailId) => {
    const normalizedId = String(emailId || '');
    if (!normalizedId) {
        return null;
    }

    ensureStorageDir();
    const indexPath = getEmailIndexPath(normalizedId);
    if (fs.existsSync(indexPath)) {
        try {
            const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
            const cached = getCachedJob(index.cache_key);
            if (cached) {
                if (!cached.summary && index.summary) {
                    cached.summary = index.summary;
                }
                return cached;
            }
        } catch {
            // Fall through to meta scan.
        }
    }

    for (const file of fs.readdirSync(STORAGE_DIR)) {
        if (!file.endsWith('.json') || file.startsWith('email-')) {
            continue;
        }

        const metaPath = path.join(STORAGE_DIR, file);
        try {
            const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
            if (String(meta.email_id || '') !== normalizedId) {
                continue;
            }

            const cacheKey = file.replace(/\.json$/, '');
            const cached = getCachedJob(cacheKey);
            if (cached) {
                rememberEmailCache(normalizedId, cacheKey, cached.summary || meta.summary || '');
                return cached;
            }
        } catch {
            continue;
        }
    }

    return null;
};

const getJobSnapshot = (job) => ({
    job_id: job.job_id,
    status: job.status,
    summary: job.summary || '',
    audio_url: job.status === 'ready' ? `/read-aloud/audio/${job.filename}` : '',
    ...(job.streamPath && job.status !== 'ready' && job.status !== 'error'
        ? {
            stream_url: `/read-aloud/${job.job_id}/stream`,
            recording_url: `/read-aloud/audio/${job.filename}`
        }
        : {}),
    error: job.error || ''
});

const findCachedAudio = (cacheKey) => {
    if (!/^[a-f0-9]{32}$/.test(cacheKey)) return null;
    return [STREAM_EXTENSION, AUDIO_EXTENSION]
        .map(extension => path.join(STORAGE_DIR, `${cacheKey}.${extension}`))
        .find(filePath => fs.existsSync(filePath));
};

const getCachedJob = (cacheKey) => {
    const filePath = findCachedAudio(cacheKey);
    const metaPath = path.join(STORAGE_DIR, `${cacheKey}.json`);

    if (!filePath || !fs.existsSync(metaPath)) {
        return null;
    }

    const filename = path.basename(filePath);
    const stat = fs.statSync(filePath);
    if (Date.now() - stat.mtimeMs > CACHE_TTL_MS) {
        return null;
    }

    try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        if (meta.render_version !== TTS_RENDER_VERSION || (filename.endsWith('.mp4') && meta.account_id !== getActiveAccountId())) {
            return null;
        }
        return {
            job_id: cacheKey,
            status: 'ready',
            filename,
            ...(meta.account_id ? { accountId: meta.account_id } : {}),
            summary: meta.summary || ''
        };
    } catch {
        if (filename.endsWith('.mp4')) return null;
        return {
            job_id: cacheKey,
            status: 'ready',
            filename,
            summary: ''
        };
    }
};

const getKokoroModel = async () => {
    if (!kokoroModelPromise) {
        logPipelineEvent('tts.model.load_start', {
            model_id: MODEL_ID,
            dtype: KOKORO_DTYPE,
            device: KOKORO_DEVICE
        });
        kokoroModelPromise = import('kokoro-js').then(({ KokoroTTS }) => (
            KokoroTTS.from_pretrained(MODEL_ID, {
                dtype: KOKORO_DTYPE,
                device: KOKORO_DEVICE
            })
        )).then((model) => {
            logPipelineEvent('tts.model.load_ready', {
                model_id: MODEL_ID,
                dtype: KOKORO_DTYPE,
                device: KOKORO_DEVICE
            });
            return model;
        }).catch((error) => {
            logPipelineEvent('tts.model.load_failed', {
                model_id: MODEL_ID,
                dtype: KOKORO_DTYPE,
                device: KOKORO_DEVICE,
                error: getErrorLogContext(error)
            }, 'error');
            kokoroModelPromise = null;
            throw error;
        });
    }
    return kokoroModelPromise;
};

const JOB_STALE_MS = 10 * 60 * 1000;

const createJob = (cacheKey, settings) => {
    const accountId = getActiveAccountId();
    const live = Boolean(accountId && isFishAudioEnabled(settings));
    const filename = `${cacheKey}.${live ? STREAM_EXTENSION : AUDIO_EXTENSION}`;
    return {
        job_id: cacheKey,
        status: 'queued',
        filename,
        filePath: path.join(STORAGE_DIR, filename),
        metaPath: path.join(STORAGE_DIR, `${cacheKey}.json`),
        ...(live ? {
            accountId,
            streamPath: path.join(fs.mkdtempSync(path.join(STORAGE_DIR, `${cacheKey}-`)), filename)
        } : {}),
        summary: '',
        error: '',
        started_at: Date.now()
    };
};

const isJobStale = (job) => (
    Boolean(job?.started_at)
    && Date.now() - job.started_at > JOB_STALE_MS
    && job.status !== 'ready'
);

const isTempRenderDir = (file = '') => /^[a-f0-9]{32}-/.test(String(file || ''));

export const splitSummaryForTts = (value = '', maxChars = TTS_CHUNK_MAX_CHARS) => {
    const text = String(value || '').replace(/\s+/g, ' ').trim();
    if (!text) {
        return [];
    }

    const sentenceParts = text
        .split(/(?<=[.!?…。？！])\s+/)
        .map((part) => part.trim())
        .filter(Boolean);

    const chunks = [];
    const splitLongPart = (part) => {
        const parts = [];
        let remaining = part;
        while (remaining.length > maxChars) {
            let splitAt = remaining.lastIndexOf(' ', maxChars);
            if (splitAt < Math.floor(maxChars * 0.6)) {
                splitAt = maxChars;
            }
            parts.push(remaining.slice(0, splitAt).trim());
            remaining = remaining.slice(splitAt).trim();
        }
        if (remaining) {
            parts.push(remaining);
        }
        return parts;
    };

    let current = '';
    for (const sentence of sentenceParts) {
        const parts = sentence.length > maxChars ? splitLongPart(sentence) : [sentence];
        for (const part of parts) {
            if (!part) {
                continue;
            }

            const next = current ? `${current} ${part}` : part;
            if (next.length <= maxChars) {
                current = next;
                continue;
            }

            if (current) {
                chunks.push(current);
            }
            current = part;
        }
    }

    if (current) {
        chunks.push(current);
    }

    return chunks;
};

const escapeConcatPath = (filePath) => String(filePath).replace(/'/g, "'\\''");

const generateAudioForSummary = async (job, summary, email = null, settings = {}) => {
    ensureStorageDir();
    const tempDir = fs.mkdtempSync(path.join(STORAGE_DIR, `${job.job_id}-`));
    const startedAt = Date.now();
    const useFish = isFishAudioEnabled(settings);
    const fish = getFishAudioConfig(settings);
    const provider = useFish ? 'fishaudio' : 'kokoro';
    const voice = useFish ? (fish.voice || 'default') : getKokoroVoice(settings);
    const chunks = splitSummaryForTts(summary, useFish ? FISHAUDIO_CHUNK_MAX_CHARS : TTS_CHUNK_MAX_CHARS);
    const logContext = {
        ...getEmailLogContext(email),
        job_id: job.job_id,
        provider,
        voice,
        model: useFish ? fish.model : '',
        chunk_count: chunks.length,
        summary_length: String(summary || '').length
    };

    try {
        logPipelineEvent('tts.audio.generate_start', logContext);
        const tts = useFish ? null : await getKokoroModel();
        const wavPaths = [];
        for (const [index, chunk] of chunks.entries()) {
            const chunkStartedAt = Date.now();
            const wavPath = path.join(tempDir, `${String(index).padStart(3, '0')}.wav`);
            if (useFish) {
                const bytes = await synthesizeFishAudio({ text: chunk, config: fish });
                fs.writeFileSync(wavPath, bytes);
            } else {
                const audio = await tts.generate(chunk, {
                    voice,
                    speed: 1
                });
                await audio.save(wavPath);
            }
            const wavSize = fs.existsSync(wavPath) ? fs.statSync(wavPath).size : 0;
            logPipelineEvent('tts.audio.chunk_ready', {
                ...logContext,
                chunk_index: index,
                chunk_length: chunk.length,
                wav_size: wavSize,
                duration_ms: Date.now() - chunkStartedAt
            });
            wavPaths.push(wavPath);
        }

        const concatPath = path.join(tempDir, 'concat.txt');
        fs.writeFileSync(
            concatPath,
            wavPaths.map((wavPath) => `file '${escapeConcatPath(wavPath)}'`).join('\n')
        );

        await execFileAsync(FFMPEG_PATH, [
            '-y',
            '-f',
            'concat',
            '-safe',
            '0',
            '-i',
            concatPath,
            '-c:a',
            'libopus',
            '-b:a',
            OGG_BITRATE,
            '-vbr',
            'on',
            job.filePath
        ]);
        const outputSize = fs.existsSync(job.filePath) ? fs.statSync(job.filePath).size : 0;
        fs.writeFileSync(job.metaPath, JSON.stringify({
            summary,
            email_id: String(email?._id || ''),
            render_version: TTS_RENDER_VERSION,
            chunks: chunks.length,
            created_at: new Date().toISOString()
        }));
        logPipelineEvent('tts.audio.ready', {
            ...logContext,
            output_size: outputSize,
            bitrate: OGG_BITRATE,
            duration_ms: Date.now() - startedAt
        });
    } catch (error) {
        logPipelineEvent('tts.audio.failed', {
            ...logContext,
            duration_ms: Date.now() - startedAt,
            error: getErrorLogContext(error)
        }, 'error');
        throw error;
    } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
        logPipelineEvent('tts.audio.temp_cleaned', {
            ...logContext,
            duration_ms: Date.now() - startedAt
        });
    }
};

const finalizeReadyJob = (job, email, summary = '') => {
    if (email?._id) {
        rememberEmailCache(email._id, job.job_id, summary || job.summary || '');
    }
    return getJobSnapshot(job);
};

const processJob = async (job, email, settings, summaryText = '', options = {}) => {
    const wavPath = path.join(STORAGE_DIR, `${job.job_id}.wav`);
    const startedAt = Date.now();
    const force = Boolean(options.force);
    const logContext = {
        ...getEmailLogContext(email),
        job_id: job.job_id,
        force
    };

    try {
        job.status = 'processing';
        logPipelineEvent('tts.job.start', logContext);
        const modelKey = summaryModelKey(settings);
        const storedModel = String(email?.read_summary_model || '');
        // Regenerate when the stored summary came from a different model/provider
        // (stale/truncated) or when the caller asked for a rebuild.
        const storedSummary = summaryText
            || (force || storedModel !== modelKey ? '' : getStoredEmailSummary(email));
        const summaryRequest = {
            settings,
            prompt: buildSummaryPrompt(email),
            trace: getEmailLogContext(email)
        };
        let summary = storedSummary;
        if (job.streamPath) {
            const collectSummary = async function* (signal) {
                for await (const delta of streamEmailSummary({ ...summaryRequest, signal })) {
                    summary += delta;
                    yield delta;
                }
            };
            const liveStartedAt = Date.now();
            await renderFishAudioStream({
                output: job.streamPath,
                getSegments: signal => storedSummary
                    ? splitSummaryForTts(storedSummary, FISHAUDIO_CHUNK_MAX_CHARS)
                    : speechSegments(collectSummary(signal), splitSummaryForTts, FISHAUDIO_CHUNK_MAX_CHARS),
                config: getFishAudioConfig(settings),
                ffmpeg: FFMPEG_PATH
            });
            summary = summary.trim();
            if (!summary || jobs.get(job.job_id) !== job) throw new Error('Read-aloud audio is no longer current.');
            fs.writeFileSync(job.metaPath, JSON.stringify({
                summary,
                email_id: String(email?._id || ''),
                account_id: job.accountId,
                render_version: TTS_RENDER_VERSION,
                created_at: new Date().toISOString()
            }));
            fs.renameSync(job.streamPath, job.filePath);
            logPipelineEvent('tts.audio.stream_ready', {
                ...logContext, duration_ms: Date.now() - liveStartedAt
            });
        } else if (!summary) {
            summary = await summarizeEmailWithSettings(summaryRequest);
        }

        if (!storedSummary && email?._id) {
            await safePersistEmailReadAloudFields(email, {
                read_summary: summary,
                read_summary_status: 'ready',
                read_summary_model: modelKey,
                read_summary_at: new Date()
            }).catch(() => {});
        }

        job.summary = summary;
        if (!job.streamPath) await generateAudioForSummary(job, summary, email, settings);
        job.status = 'ready';
        logPipelineEvent('tts.job.ready', {
            ...logContext,
            duration_ms: Date.now() - startedAt,
            summary_length: summary.length
        });
        return finalizeReadyJob(job, email, summary);
    } catch (error) {
        job.status = 'error';
        job.error = error.message || 'Could not generate read aloud audio';
        fs.rmSync(wavPath, { force: true });
        logPipelineEvent('tts.job.failed', {
            ...logContext,
            duration_ms: Date.now() - startedAt,
            error: getErrorLogContext(error)
        }, 'error');
        throw error;
    } finally {
        if (job.streamPath) fs.rmSync(path.dirname(job.streamPath), { recursive: true, force: true });
    }
};

export const prefetchReadAloudAudioAwait = async (email, settings, summaryText = '') => {
    if (!hasSummaryProviderConfigured(settings) || !summaryText) {
        throw new Error('Summary text is required before generating read aloud audio.');
    }

    ensureStorageDir();
    const cacheKey = getCacheKey(email, settings);
    const cached = getCachedJob(cacheKey) || getCachedJob(getCacheKey(email, settings, { legacy: true }));
    if (cached) {
        jobs.set(cached.job_id, cached);
        if (email?._id) {
            rememberEmailCache(email._id, cached.job_id, cached.summary || summaryText);
        }
        logPipelineEvent('tts.prefetch.cache_hit', {
            ...getEmailLogContext(email),
            job_id: cacheKey
        });
        return getJobSnapshot(cached);
    }

    const existing = jobs.get(cacheKey);
    if (existing?.status === 'ready') {
        logPipelineEvent('tts.prefetch.existing_ready', {
            ...getEmailLogContext(email),
            job_id: cacheKey
        });
        return getJobSnapshot(existing);
    }

    if (existing?.processing && !isJobStale(existing)) return existing.processing;
    const job = createJob(cacheKey, settings);
    jobs.set(cacheKey, job);
    logPipelineEvent('tts.prefetch.queued', {
        ...getEmailLogContext(email),
        job_id: cacheKey,
        synchronous: true
    });
    job.processing = processJob(job, email, settings, summaryText);
    return job.processing;
};

export const prefetchReadAloudAudio = (email, settings, summaryText = '') => {
    if (!hasSummaryProviderConfigured(settings) || !summaryText) {
        return null;
    }

    ensureStorageDir();
    const cacheKey = getCacheKey(email, settings);
    const cached = getCachedJob(cacheKey) || getCachedJob(getCacheKey(email, settings, { legacy: true }));
    if (cached) {
        jobs.set(cached.job_id, cached);
        if (email?._id) {
            rememberEmailCache(email._id, cached.job_id, cached.summary || summaryText);
        }
        logPipelineEvent('tts.prefetch.cache_hit', {
            ...getEmailLogContext(email),
            job_id: cacheKey
        });
        return getJobSnapshot(cached);
    }

    const existing = jobs.get(cacheKey);
    if (existing && existing.status !== 'error') {
        logPipelineEvent('tts.prefetch.existing', {
            ...getEmailLogContext(email),
            job_id: cacheKey,
            status: existing.status
        });
        return getJobSnapshot(existing);
    }

    const job = createJob(cacheKey, settings);
    jobs.set(cacheKey, job);
    logPipelineEvent('tts.prefetch.queued', {
        ...getEmailLogContext(email),
        job_id: cacheKey,
        synchronous: false
    });
    job.processing = processJob(job, email, settings, summaryText);
    job.processing.catch(() => {});
    return getJobSnapshot(job);
};

export const canReadAloud = async () => {
    const settings = await getSettings();
    return hasSummaryProviderConfigured(settings);
};

export const startReadAloudJob = async (email, options = {}) => {
    ensureStorageDir();
    const settings = await getSettings();
    const force = Boolean(options.force);

    if (!hasSummaryProviderConfigured(settings)) {
        throw new Error('Save a summary provider API key before using read aloud.');
    }

    const emailId = String(email?._id || '');
    const cacheKey = getCacheKey(email, settings);
    const existingJob = jobs.get(cacheKey);
    if (force && existingJob?.streamPath && existingJob.status === 'processing' && !isJobStale(existingJob)) {
        return getJobSnapshot(existingJob);
    }

    // Rebuild: drop the cached audio + summary for this email and start fresh.
    if (force && emailId) {
        deleteReadAloudAssetsForEmail(emailId);
        jobs.delete(cacheKey);
        logPipelineEvent('tts.manual.rebuild', {
            ...getEmailLogContext(email),
            job_id: cacheKey
        });
    }

    // Only reuse the stored summary when it was produced by the current model;
    // otherwise leave it empty so the pipeline regenerates a fresh one.
    const modelKey = summaryModelKey(settings);
    const storedSummary = (!force && String(email?.read_summary_model || '') === modelKey)
        ? getStoredEmailSummary(email)
        : '';

    // The email index can point at an older render (different voice/model); only
    // trust it when it matches the cache key for the voice selected right now.
    let cached = force ? null : getCachedJob(cacheKey) || getCachedJob(getCacheKey(email, settings, { legacy: true }));
    if (!cached && !force && emailId) {
        const indexed = getCachedJobForEmailId(emailId);
        if (indexed && indexed.job_id === cacheKey) {
            cached = indexed;
        }
    }

    if (cached) {
        jobs.set(cached.job_id, cached);
        if (emailId) {
            rememberEmailCache(emailId, cached.job_id, cached.summary || storedSummary);
        }
        logPipelineEvent('tts.manual.cache_hit', {
            ...getEmailLogContext(email),
            job_id: cached.job_id
        });
        return getJobSnapshot(cached);
    }

    const existing = jobs.get(cacheKey);
    if (existing?.status === 'ready') {
        logPipelineEvent('tts.manual.existing_ready', {
            ...getEmailLogContext(email),
            job_id: cacheKey
        });
        return getJobSnapshot(existing);
    }

    if (existing && (existing.status === 'queued' || existing.status === 'processing') && !isJobStale(existing)) {
        logPipelineEvent('tts.manual.existing', {
            ...getEmailLogContext(email),
            job_id: cacheKey,
            status: existing.status
        });
        return getJobSnapshot(existing);
    }

    if (existing && isJobStale(existing)) {
        jobs.delete(cacheKey);
        logPipelineEvent('tts.manual.stale_replaced', {
            ...getEmailLogContext(email),
            job_id: cacheKey,
            status: existing.status
        }, 'warn');
    }

    const job = createJob(cacheKey, settings);
    if (storedSummary) {
        job.summary = storedSummary;
    }

    jobs.set(cacheKey, job);
    logPipelineEvent('tts.manual.queued', {
        ...getEmailLogContext(email),
        job_id: cacheKey,
        has_stored_summary: Boolean(storedSummary)
    });
    job.processing = processJob(job, email, settings, storedSummary || '', { force });
    job.processing.catch(() => {});
    return getJobSnapshot(job);
};

export const getReadAloudJob = (jobId) => {
    ensureStorageDir();
    const id = String(jobId || '');
    const job = jobs.get(id) || getCachedJob(id);
    if (!job || (job.accountId && job.accountId !== getActiveAccountId())) {
        return null;
    }
    jobs.set(id, job);
    return getJobSnapshot(job);
};

export const getReadAloudAudioPath = (filename) => {
    const safeName = path.basename(String(filename || ''));
    if (!/^[a-f0-9]{32}\.(ogg|mp4)$/.test(safeName)) {
        return null;
    }
    if (safeName.endsWith('.mp4') && getCachedJob(safeName.slice(0, -4))?.filename !== safeName) return null;
    const filePath = path.join(STORAGE_DIR, safeName);
    if (!fs.existsSync(filePath)) {
        return null;
    }
    return filePath;
};

export const getReadAloudStream = (jobId, signal) => {
    const job = jobs.get(jobId);
    if (job?.streamPath && job.accountId === getActiveAccountId()) return followReadAloudFile(job, signal);
    const cached = getCachedJob(jobId);
    if (!cached?.filename.endsWith('.mp4')) return null;
    return followReadAloudFile({ status: 'ready', filePath: path.join(STORAGE_DIR, cached.filename) }, signal);
};

const deleteCacheFiles = (cacheKey, deleted = null) => {
    if (!cacheKey) {
        return;
    }

    const files = [
        path.join(STORAGE_DIR, `${cacheKey}.${AUDIO_EXTENSION}`),
        path.join(STORAGE_DIR, `${cacheKey}.${STREAM_EXTENSION}`),
        path.join(STORAGE_DIR, `${cacheKey}.json`),
        path.join(STORAGE_DIR, `${cacheKey}.wav`)
    ];

    files.forEach((filePath) => {
        if (!fs.existsSync(filePath)) {
            return;
        }

        fs.rmSync(filePath, { force: true });
        deleted?.add(filePath);
    });

    jobs.delete(cacheKey);
};

export const deleteReadAloudRecording = (emailId, jobId) => {
    if (!/^[a-f0-9]{32}$/.test(jobId)) return false;
    const cached = getCachedJob(jobId);
    if (!cached) return false;
    const meta = JSON.parse(fs.readFileSync(path.join(STORAGE_DIR, `${jobId}.json`), 'utf8'));
    if (meta.email_id !== emailId) return false;

    deleteCacheFiles(jobId);
    const indexPath = getEmailIndexPath(emailId);
    let index;
    try {
        index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    } catch {
        // A missing or malformed index does not prevent deleting the recording.
    }
    if (index?.cache_key === jobId) fs.rmSync(indexPath, { force: true });
    return true;
};

export const deleteReadAloudAssetsForEmail = (emailId) => {
    const normalizedId = String(emailId || '').trim();
    if (!normalizedId) {
        return 0;
    }

    ensureStorageDir();
    const deleted = new Set();
    const indexPath = getEmailIndexPath(normalizedId);

    if (fs.existsSync(indexPath)) {
        try {
            const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
            deleteCacheFiles(index.cache_key, deleted);
        } catch {
            // Ignore malformed index files.
        }

        fs.rmSync(indexPath, { force: true });
        deleted.add(indexPath);
    }

    for (const file of fs.readdirSync(STORAGE_DIR)) {
        if (!file.endsWith('.json') || file.startsWith('email-')) {
            continue;
        }

        const metaPath = path.join(STORAGE_DIR, file);
        try {
            const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
            if (String(meta.email_id || '') !== normalizedId) {
                continue;
            }

            deleteCacheFiles(file.replace(/\.json$/, ''), deleted);
        } catch {
            continue;
        }
    }

    return deleted.size;
};

export const deleteReadAloudAssetsForEmails = (emailIds = []) => {
    const uniqueIds = [...new Set(emailIds.map((id) => String(id || '').trim()).filter(Boolean))];
    return uniqueIds.reduce((total, emailId) => total + deleteReadAloudAssetsForEmail(emailId), 0);
};

export const cleanupReadAloudAudio = () => {
    ensureStorageDir();
    const now = Date.now();
    let removedFiles = 0;
    let removedDirs = 0;
    for (const file of fs.readdirSync(STORAGE_DIR)) {
        const filePath = path.join(STORAGE_DIR, file);
        const stat = fs.statSync(filePath);
        const ageMs = now - stat.mtimeMs;
        if (stat.isDirectory()) {
            if ((isTempRenderDir(file) && ageMs > JOB_STALE_MS) || ageMs > CACHE_TTL_MS) {
                fs.rmSync(filePath, { recursive: true, force: true });
                removedDirs += 1;
            }
            continue;
        }

        if (ageMs > CACHE_TTL_MS) {
            fs.rmSync(filePath, { force: true });
            removedFiles += 1;
        }
    }

    for (const file of fs.readdirSync(STORAGE_DIR)) {
        if (!file.startsWith('email-') || !file.endsWith('.json')) {
            continue;
        }

        const indexPath = path.join(STORAGE_DIR, file);
        try {
            const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
            if (!findCachedAudio(index.cache_key)) {
                fs.rmSync(indexPath, { force: true });
                removedFiles += 1;
            }
        } catch {
            fs.rmSync(indexPath, { force: true });
            removedFiles += 1;
        }
    }

    for (const [jobId, job] of jobs.entries()) {
        if (job.status === 'ready' && !fs.existsSync(path.join(STORAGE_DIR, job.filename))) {
            jobs.delete(jobId);
        }
    }
    if (removedFiles > 0 || removedDirs > 0) {
        logPipelineEvent('tts.cleanup.removed', {
            removed_files: removedFiles,
            removed_dirs: removedDirs
        });
    }
};

export const startReadAloudCleanup = () => {
    cleanupReadAloudAudio();
    if (!cleanupTimer) {
        cleanupTimer = setInterval(cleanupReadAloudAudio, 30 * 60 * 1000);
        cleanupTimer.unref?.();
    }
};
