import { pipeline } from 'node:stream/promises';
import { getReadAloudStream } from '../services/read-aloud-service.js';

export const serveReadAloudStream = async (request, response) => {
    const abort = new AbortController();
    const stream = getReadAloudStream(request.params.jobId, abort.signal);
    if (!stream) return response.sendStatus(404);

    const disconnect = () => abort.abort();
    response.once('close', disconnect);
    response.set({
        'Content-Type': 'audio/mp4',
        'Cache-Control': 'private, no-store, no-transform',
        'X-Accel-Buffering': 'no'
    });
    response.flushHeaders();
    try {
        await pipeline(stream, response, { signal: abort.signal });
    } catch {
        // Terminating an incomplete response lets the player detect a failed stream.
        response.destroy();
    } finally {
        response.off('close', disconnect);
    }
};
