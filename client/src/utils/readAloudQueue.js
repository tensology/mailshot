export const isPreparingRecording = (item) => item?.status === 'preparing';

export const nextRecording = (items, currentId) => {
    const index = items.findIndex(item => item.emailId === currentId);
    return items.slice(index + 1).find(item =>
        !item.played && item.status !== 'error'
    )?.emailId || '';
};

export const getStoredRecordings = (key) => {
    try {
        const rows = JSON.parse(sessionStorage.getItem(key));
        if (!Array.isArray(rows)) return [];
        return rows.filter(item => typeof item?.emailId === 'string' && typeof item.subject === 'string');
    } catch {
        return [];
    }
};

export const storeRecordings = (key, items) => {
    try {
        sessionStorage.setItem(key, JSON.stringify(items.map(({ emailId, subject, status, played, job }) => ({
            emailId, subject, status, played,
            ...(status === 'ready' && job?.audio_url ? { job: { job_id: job.job_id, audio_url: job.audio_url } } : {})
        }))));
    } catch {
        // Browsers can deny session storage.
    }
};
