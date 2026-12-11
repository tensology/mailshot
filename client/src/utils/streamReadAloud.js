const MIME_TYPE = 'audio/mp4; codecs="mp4a.40.2"';

const getMediaSource = () => [globalThis.MediaSource, globalThis.ManagedMediaSource]
    .find(Media => Media?.isTypeSupported(MIME_TYPE));

export const supportsReadAloudStreaming = () => Boolean(getMediaSource());

const waitForMediaEvent = (target, eventName, signal) => new Promise((resolve, reject) => {
    if (signal.aborted) {
        reject(signal.reason);
        return;
    }
    const listeners = new AbortController();
    const finish = (error) => {
        listeners.abort();
        if (error) reject(error);
        else resolve();
    };
    const options = { once: true, signal: listeners.signal };
    signal.addEventListener('abort', () => finish(signal.reason), options);
    target.addEventListener(eventName, () => finish(), options);
    target.addEventListener('error', () => finish(new Error('Could not buffer read summary audio.')), options);
});

export const openReadAloudStream = (fetchAudio, signal) => {
    const Media = getMediaSource();
    const media = new Media();
    const url = URL.createObjectURL(media);
    const finished = (async () => {
        await waitForMediaEvent(media, 'sourceopen', signal);
        const buffer = media.addSourceBuffer(MIME_TYPE);
        const response = await fetchAudio();
        const reader = response.body.getReader();
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer.appendBuffer(value);
                await waitForMediaEvent(buffer, 'updateend', signal);
            }
            if (!buffer.buffered.length) throw new Error('No read summary audio arrived.');
            media.endOfStream();
        } finally {
            await reader.cancel().catch(() => {});
        }
    })();
    return { url, finished };
};
