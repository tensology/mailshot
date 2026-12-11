import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import API from '../services/api';
import { API_URLS } from '../services/api.urls';
import { API_URL } from '../config/env';
import { getActiveAccountId, getAuthToken, useAuth } from './AuthContext';
import IconButton from '../components/ui/IconButton';
import Toast from '../components/ui/Toast';
import MailshotIcon from '../components/ui/MailshotIcon';
import ReadAloudVoicePicker from '../components/ReadAloudVoicePicker';
import { openReadAloudStream, supportsReadAloudStreaming } from '../utils/streamReadAloud';
import {
    clampReadSummaryPosition,
    getDefaultReadSummaryPosition
} from '../utils/readSummaryPanel';

const playbackRates = [0.75, 1, 1.25, 1.5, 2];
const POLL_MS = 2500;

const ReadSummaryContext = createContext(null);
const PANEL_STORAGE_KEY = 'mailshot:read-summary-panel-position';

const buildAudioRequestUrl = (path) => {
    if (!path) {
        return '';
    }

    const base = String(API_URL || '').replace(/\/$/, '');
    const pathPart = path.startsWith('/') ? path : `/${path}`;
    return `${base}${pathPart}`;
};

const fetchAuthorizedAudio = async (path, signal) => {
    const url = buildAudioRequestUrl(path);
    const token = getAuthToken();
    const account = getActiveAccountId();
    // The audio URL is stable per cache key, so bust caches when the clip is rebuilt.
    const bustedUrl = `${url}${url.includes('?') ? '&' : '?'}v=${Date.now()}`;
    const response = await fetch(bustedUrl, {
        headers: {
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(account ? { 'X-Account-Id': account } : {})
        },
        cache: 'no-store',
        signal
    });

    if (!response.ok) {
        throw new Error('Could not load read summary audio');
    }

    return response;
};

const isJobPayload = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const requestApi = async (urlObject, payload = {}, type = '') => {
    try {
        const response = await API(urlObject, payload, type);
        return { data: response.data, error: '' };
    } catch (error) {
        return {
            data: null,
            error: error?.response?.data?.message || error?.response?.data || error?.message || 'Request failed'
        };
    }
};

const readStoredPanelPosition = () => {
    if (typeof window === 'undefined') {
        return null;
    }

    try {
        const parsed = JSON.parse(window.localStorage.getItem(PANEL_STORAGE_KEY) || 'null');
        return Number.isFinite(parsed?.x) && Number.isFinite(parsed?.y) ? parsed : null;
    } catch {
        return null;
    }
};

const storePanelPosition = (position) => {
    if (typeof window === 'undefined') {
        return;
    }

    try {
        window.localStorage.setItem(PANEL_STORAGE_KEY, JSON.stringify(position));
    } catch {
        // Ignore storage failures; dragging should still work for this session.
    }
};

const ReadSummaryShell = ({ children, tone = 'default' }) => (
    <div
        className={`fixed bottom-4 left-4 z-[80] w-[min(24rem,calc(100vw-2rem))] rounded-2xl border bg-slate-900 p-4 text-white shadow-2xl ${
            tone === 'preparing' ? 'border-blue-500/40' : 'border-slate-800'
        }`}
    >
        {children}
    </div>
);

const formatClock = (seconds) => {
    if (!Number.isFinite(seconds) || seconds < 0) {
        return '0:00';
    }
    const whole = Math.floor(seconds);
    return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

const ReadSummaryPlayer = ({
    audioUrl,
    streaming,
    seekReady,
    onAudioError,
    onClose,
    panelRef,
    position,
    onDragStart,
    voices = [],
    activeVoiceId = '',
    onSelectVoice,
    voicesLoading = false,
    voicesError = '',
    onRetryVoices
}) => {
    const audioRef = useRef(null);
    const [playing, setPlaying] = useState(false);
    const [current, setCurrent] = useState(0);
    const [duration, setDuration] = useState(0);
    const [rate, setRate] = useState(1);
    const [buffering, setBuffering] = useState(true);
    const activeVoice = voices.find((voice) => voice.id === activeVoiceId) || null;
    const progress = duration > 0 ? Math.min(100, (current / duration) * 100) : 0;

    const togglePlay = () => {
        const audio = audioRef.current;
        if (!audio) {
            return;
        }
        if (audio.paused) {
            audio.play().catch(() => {});
        } else {
            audio.pause();
        }
    };

    const seek = (event) => {
        const value = Number(event.target.value);
        const audio = audioRef.current;
        if (audio && Number.isFinite(value)) {
            audio.currentTime = value;
        }
        setCurrent(value);
    };

    const changeRate = (event) => {
        const next = Number(event.target.value);
        setRate(next);
        if (audioRef.current) {
            audioRef.current.playbackRate = next;
        }
    };

    return (
        <ReadSummaryShell>
            <audio
                ref={node => {
                    audioRef.current = node;
                    if (node) node.disableRemotePlayback = true;
                }}
                src={audioUrl || undefined}
                autoPlay={Boolean(audioUrl)}
                preload="auto"
                onTimeUpdate={(event) => setCurrent(event.currentTarget.currentTime)}
                onLoadedMetadata={(event) => {
                    event.currentTarget.playbackRate = rate;
                }}
                onDurationChange={(event) => {
                    const next = event.currentTarget.duration;
                    setDuration(Number.isFinite(next) ? next : 0);
                }}
                onPlay={() => setPlaying(true)}
                onPlaying={() => setBuffering(false)}
                onWaiting={() => setBuffering(true)}
                onCanPlay={() => setBuffering(false)}
                onPause={() => setPlaying(false)}
                onEnded={() => { setPlaying(false); setBuffering(false); }}
                onError={onAudioError}
            />

            <div className="flex items-center gap-3">
                <ReadAloudVoicePicker voices={voices} activeVoiceId={activeVoiceId} loading={voicesLoading} error={voicesError} onRetry={onRetryVoices} onSelect={onSelectVoice} />

                <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{activeVoice?.name || 'Read summary'}</p>
                    <p className="truncate text-xs text-slate-400" role="status">
                        {buffering ? 'Buffering audio…' : streaming ? 'Streaming summary' : 'Read summary'}
                    </p>
                </div>

                <IconButton label="Close player" size="sm" onClick={onClose} className="shrink-0 self-start text-slate-300 hover:bg-slate-800">
                    <MailshotIcon name="close" size={20} />
                </IconButton>
            </div>

            <div className="mt-3 flex items-center gap-3">
                <button
                    type="button"
                    onClick={togglePlay}
                    disabled={!audioUrl}
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow transition hover:scale-105 disabled:opacity-40"
                    aria-label={playing ? 'Pause' : 'Play'}
                >
                    {playing
                        ? <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></svg>
                        : <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>}
                </button>

                <div className="min-w-0 flex-1">
                    <input
                        type="range"
                        min="0"
                        max={duration || 0}
                        step="0.1"
                        value={Math.min(current, duration || 0)}
                        onChange={seek}
                        disabled={!seekReady || !duration}
                        aria-label="Seek"
                        className="h-1.5 w-full cursor-pointer appearance-none rounded-full disabled:opacity-40"
                        style={{ background: `linear-gradient(to right, #ffffff ${progress}%, #334155 ${progress}%)` }}
                    />
                    <div className="mt-1 flex items-center justify-between text-[11px] tabular-nums text-slate-400">
                        <span>{formatClock(current)}</span>
                        <span>{seekReady ? formatClock(duration) : '—'}</span>
                    </div>
                </div>

                <select
                    value={rate}
                    onChange={changeRate}
                    className="h-8 shrink-0 rounded-md border border-slate-700 bg-slate-800 px-2 text-xs text-slate-200 outline-none focus:border-blue-500"
                    aria-label="Playback speed"
                >
                    {playbackRates.map((value) => (
                        <option key={value} value={value}>{value}x</option>
                    ))}
                </select>
            </div>

        </ReadSummaryShell>
    );
};


const ReadSummaryPreparing = ({ message = 'Preparing read summary', summary = '' }) => (
    <ReadSummaryShell tone="preparing">
        <div className="flex items-center gap-3">
            <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl border border-slate-700 bg-slate-800 shadow-lg">
                <MailshotIcon name="refresh" size={28} active />
            </span>
            <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-white">{message}</p>
                {summary && <p className="mt-0.5 line-clamp-2 text-xs text-slate-400">{summary}</p>}
            </div>
        </div>
    </ReadSummaryShell>
);

export const ReadSummaryProvider = ({ children }) => {
    const { isAuthenticated, activeAccountId } = useAuth();
    const [enabled, setEnabled] = useState(false);
    const [playerJob, setPlayerJob] = useState(null);
    const [audioUrl, setAudioUrl] = useState('');
    const [seekReady, setSeekReady] = useState(false);
    const [pendingEmailId, setPendingEmailId] = useState('');
    const [pendingJobId, setPendingJobId] = useState('');
    const [preparingMessage, setPreparingMessage] = useState('Preparing read summary');
    const [preparingSummary, setPreparingSummary] = useState('');
    const [toast, setToast] = useState({ open: false, message: '', severity: 'success' });
    const [contextMenu, setContextMenu] = useState({ open: false, x: 0, y: 0, emailId: '' });
    const [voices, setVoices] = useState([]);
    const [activeVoiceId, setActiveVoiceId] = useState('');
    const [voicesLoading, setVoicesLoading] = useState(false);
    const [voicesError, setVoicesError] = useState('');
    const [playerEmailId, setPlayerEmailId] = useState('');
    const panelRef = useRef(null);
    const voicesLoadedRef = useRef(false);
    const dragRef = useRef(null);
    const pendingJobIdRef = useRef('');
    const playbackRequest = useRef(0);
    const pollTimerRef = useRef(null);
    const [panelPosition, setPanelPosition] = useState(() => (
        readStoredPanelPosition() || getDefaultReadSummaryPosition({
            viewportWidth: typeof window === 'undefined' ? 0 : window.innerWidth,
            viewportHeight: typeof window === 'undefined' ? 0 : window.innerHeight
        })
    ));

    const getPanelBounds = useCallback(() => {
        const rect = panelRef.current?.getBoundingClientRect();
        return {
            viewportWidth: window.innerWidth,
            viewportHeight: window.innerHeight,
            panelWidth: rect?.width || 384,
            panelHeight: rect?.height || 160
        };
    }, []);

    const updatePanelPosition = useCallback((nextPosition, persist = false) => {
        const clamped = clampReadSummaryPosition({
            ...nextPosition,
            ...getPanelBounds()
        });
        setPanelPosition(clamped);
        if (persist) {
            storePanelPosition(clamped);
        }
        return clamped;
    }, [getPanelBounds]);

    const startPanelDrag = useCallback((event) => {
        if (event.button !== undefined && event.button !== 0) {
            return;
        }

        event.preventDefault();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        dragRef.current = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            origin: panelPosition
        };
    }, [panelPosition]);

    useEffect(() => {
        const onPointerMove = (event) => {
            const drag = dragRef.current;
            if (!drag) {
                return;
            }

            updatePanelPosition({
                x: drag.origin.x + event.clientX - drag.startX,
                y: drag.origin.y + event.clientY - drag.startY
            });
        };

        const onPointerUp = (event) => {
            if (!dragRef.current) {
                return;
            }
            const drag = dragRef.current;
            dragRef.current = null;
            updatePanelPosition({
                x: drag.origin.x + event.clientX - drag.startX,
                y: drag.origin.y + event.clientY - drag.startY
            }, true);
        };

        window.addEventListener('pointermove', onPointerMove);
        window.addEventListener('pointerup', onPointerUp);
        window.addEventListener('pointercancel', onPointerUp);
        return () => {
            window.removeEventListener('pointermove', onPointerMove);
            window.removeEventListener('pointerup', onPointerUp);
            window.removeEventListener('pointercancel', onPointerUp);
        };
    }, [updatePanelPosition]);

    useEffect(() => {
        const onResize = () => updatePanelPosition(panelPosition, true);
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
    }, [panelPosition, updatePanelPosition]);

    const clearPollTimer = useCallback(() => {
        if (pollTimerRef.current) {
            window.clearTimeout(pollTimerRef.current);
            pollTimerRef.current = null;
        }
    }, []);

    const refreshAvailability = useCallback(async () => {
        if (!isAuthenticated || !getAuthToken()) {
            setEnabled(false);
            return;
        }

        const result = await requestApi(API_URLS.getSettings, {}, '');
        setEnabled(Boolean(result.data?.permissions?.read_aloud_enabled));
    }, [isAuthenticated]);

    useEffect(() => {
        refreshAvailability().catch(() => setEnabled(false));
    }, [refreshAvailability]);

    useEffect(() => {
        const onSettingsChanged = () => {
            refreshAvailability().catch(() => setEnabled(false));
        };

        window.addEventListener('mailshot:settings-updated', onSettingsChanged);
        return () => window.removeEventListener('mailshot:settings-updated', onSettingsChanged);
    }, [refreshAvailability]);

    useEffect(() => () => clearPollTimer(), [clearPollTimer]);

    const clearPreparing = useCallback(() => {
        setPendingEmailId('');
        setPendingJobId('');
        setPreparingMessage('Preparing read summary');
        setPreparingSummary('');
        pendingJobIdRef.current = '';
    }, []);

    const handleError = useCallback((message) => {
        clearPreparing();
        setToast({ open: true, message: message || 'Could not prepare read summary', severity: 'error' });
    }, [clearPreparing]);

    const applyReadyJob = useCallback((job) => {
        setPlayerJob(job);
        clearPreparing();
    }, [clearPreparing]);

    const pollJob = useCallback(async (jobId) => {
        const result = await requestApi(API_URLS.getReadAloudJob, {}, jobId);
        if (pendingJobIdRef.current !== jobId) {
            return;
        }

        if (result.error) {
            handleError(result.error);
            return;
        }

        if (result.data?.status === 'ready') {
            applyReadyJob(result.data);
            return;
        }

        if (result.data?.summary) {
            setPreparingSummary(result.data.summary);
        }

        if (result.data?.status === 'error') {
            handleError(result.data.error || 'Could not generate read summary audio');
            return;
        }

        pollTimerRef.current = window.setTimeout(() => {
            pollJob(jobId);
        }, POLL_MS);
    }, [applyReadyJob, handleError]);

    const startReadSummary = useCallback(async (emailId, options = {}) => {
        if (!emailId) {
            return { error: 'No email selected' };
        }

        clearPollTimer();
        const requestId = ++playbackRequest.current;
        clearPreparing();
        setPlayerEmailId(emailId);
        setPlayerJob(null);
        setPreparingMessage(options.audioReady ? 'Loading audio…' : 'Preparing read summary');
        setPreparingSummary(options.summaryPreview || '');
        setPendingEmailId(emailId);

        const result = await requestApi(API_URLS.startReadAloud, { force: Boolean(options.force) }, emailId);
        if (requestId !== playbackRequest.current) return { error: '' };
        if (!isJobPayload(result.data)) {
            const message = result.error || 'Could not prepare read summary';
            handleError(message);
            return { error: message };
        }

        if (result.data.status === 'ready') {
            applyReadyJob(result.data);
            return { data: result.data, error: '' };
        }

        if (result.data.status === 'error') {
            const message = result.data.error || 'Could not generate read summary audio';
            handleError(message);
            return { error: message };
        }

        if (result.data.summary) {
            setPreparingSummary(result.data.summary);
        }

        if (!result.data.job_id) {
            handleError('Read summary did not return a job id');
            return { error: 'Read summary did not return a job id' };
        }

        pendingJobIdRef.current = result.data.job_id;
        setPendingJobId(result.data.job_id);
        if (result.data.stream_url && supportsReadAloudStreaming()) {
            setPlayerJob(result.data);
            return { data: result.data, error: '' };
        }
        pollTimerRef.current = window.setTimeout(() => {
            pollJob(result.data.job_id);
        }, POLL_MS);
        return { data: result.data, error: '' };
    }, [applyReadyJob, clearPollTimer, clearPreparing, handleError, pollJob]);

    const loadVoices = useCallback(async () => {
        setVoicesLoading(true);
        setVoicesError('');
        const result = await requestApi(API_URLS.getTtsVoices, {}, '');
        setVoicesLoading(false);
        if (result.error) {
            setVoicesError(typeof result.error === 'string' ? result.error : 'Voices could not be loaded. Please try again.');
            return;
        }
        setVoices(Array.isArray(result.data?.voices) ? result.data.voices : []);
        setActiveVoiceId(result.data?.active_voice_id || '');
    }, []);

    const selectVoice = useCallback(async (voiceId) => {
        if (!voiceId) {
            return;
        }
        const result = await requestApi(API_URLS.updateTtsVoice, { voice_id: voiceId }, '');
        if (result.error) {
            throw new Error(typeof result.error === 'string' ? result.error : 'The voice could not be saved. Please try again.');
        }
        setActiveVoiceId(result.data?.active_voice_id || voiceId);
        if (playerEmailId) {
            startReadSummary(playerEmailId, { force: true });
        }
    }, [playerEmailId, startReadSummary]);

    // Load the voice library (and the account's saved voice) as soon as the user
    // is signed in, so the player/modal show the right character after a refresh.
    useEffect(() => {
        if (isAuthenticated && !voicesLoadedRef.current) {
            voicesLoadedRef.current = true;
            loadVoices();
        }
    }, [isAuthenticated, loadVoices]);

    const closePlayer = useCallback(() => {
        playbackRequest.current += 1;
        clearPollTimer();
        clearPreparing();
        setPlayerJob(null);
    }, [clearPollTimer, clearPreparing]);

    useEffect(closePlayer, [activeAccountId, closePlayer, isAuthenticated]);

    const openReadSummaryMenu = useCallback((event, emailId) => {
        if (!emailId) {
            return;
        }
        event.preventDefault();
        const x = Math.min(event.clientX, Math.max(8, window.innerWidth - 220));
        const y = Math.min(event.clientY, Math.max(8, window.innerHeight - 64));
        setContextMenu({ open: true, x, y, emailId });
    }, []);

    useEffect(() => {
        if (!contextMenu.open) {
            return undefined;
        }
        const close = () => setContextMenu((menu) => ({ ...menu, open: false }));
        const onKey = (event) => {
            if (event.key === 'Escape') {
                close();
            }
        };
        window.addEventListener('click', close);
        window.addEventListener('scroll', close, true);
        window.addEventListener('keydown', onKey);
        return () => {
            window.removeEventListener('click', close);
            window.removeEventListener('scroll', close, true);
            window.removeEventListener('keydown', onKey);
        };
    }, [contextMenu.open]);

    const onAudioError = useCallback(() => {
        closePlayer();
        handleError('Could not play read summary audio. Try opening it again.');
    }, [closePlayer, handleError]);

    useEffect(() => {
        setAudioUrl('');
        setSeekReady(false);
        if (!playerJob) return undefined;

        const abort = new AbortController();
        let url = '';
        const load = async () => {
            if (playerJob.stream_url) {
                const stream = openReadAloudStream(
                    () => fetchAuthorizedAudio(playerJob.stream_url, abort.signal),
                    abort.signal
                );
                url = stream.url;
                setAudioUrl(url);
                await stream.finished;
            } else {
                const response = await fetchAuthorizedAudio(playerJob.audio_url, abort.signal);
                const blob = await response.blob();
                if (abort.signal.aborted) return;
                url = URL.createObjectURL(blob);
                setAudioUrl(url);
            }
            if (abort.signal.aborted) return;
            setSeekReady(true);
            clearPreparing();
        };
        load().catch(() => {
            if (!abort.signal.aborted) onAudioError();
        });
        return () => {
            abort.abort();
            if (url) URL.revokeObjectURL(url);
        };
    }, [clearPreparing, onAudioError, playerJob]);

    const value = useMemo(() => ({
        enabled,
        pendingEmailId,
        pendingJobId,
        isPreparing: Boolean(pendingJobId || pendingEmailId),
        startReadSummary,
        openReadSummaryMenu,
        refreshAvailability
    }), [enabled, pendingEmailId, pendingJobId, startReadSummary, openReadSummaryMenu, refreshAvailability]);

    return (
        <ReadSummaryContext.Provider value={value}>
            {children}
            {playerJob && (
                <ReadSummaryPlayer
                    key={playerJob.job_id}
                    audioUrl={audioUrl}
                    streaming={Boolean(playerJob.stream_url && !seekReady)}
                    seekReady={seekReady}
                    onAudioError={onAudioError}
                    onClose={closePlayer}
                    panelRef={panelRef}
                    position={panelPosition}
                    onDragStart={startPanelDrag}
                    voices={voices}
                    activeVoiceId={activeVoiceId}
                    onSelectVoice={selectVoice}
                    voicesLoading={voicesLoading}
                    voicesError={voicesError}
                    onRetryVoices={loadVoices}
                />
            )}
            {!playerJob && (pendingJobId || pendingEmailId) && (
                <ReadSummaryPreparing
                    message={preparingMessage}
                    summary={preparingSummary}
                    panelRef={panelRef}
                    position={panelPosition}
                    onDragStart={startPanelDrag}
                />
            )}
            {contextMenu.open && (
                <div
                    role="menu"
                    className="fixed z-[90] min-w-[12rem] overflow-hidden rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 py-1 shadow-xl"
                    style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
                >
                    <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                            const targetId = contextMenu.emailId;
                            setContextMenu((menu) => ({ ...menu, open: false }));
                            startReadSummary(targetId, { force: true });
                        }}
                        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-slate-700 dark:text-slate-200 transition hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                        <MailshotIcon name="refresh" size={18} />
                        Rebuild summary
                    </button>
                </div>
            )}
            <Toast
                open={toast.open}
                message={toast.message}
                severity={toast.severity}
                onClose={() => setToast({ ...toast, open: false })}
            />
        </ReadSummaryContext.Provider>
    );
};

export const useReadSummary = () => {
    const context = useContext(ReadSummaryContext);
    if (!context) {
        throw new Error('useReadSummary must be used within ReadSummaryProvider');
    }
    return context;
};
