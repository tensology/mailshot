import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import API from '../services/api';
import { API_URLS } from '../services/api.urls';
import { API_URL } from '../config/env';
import { getActiveAccountId, getAuthToken, useAuth } from './AuthContext';
import IconButton from '../components/ui/IconButton';
import Toast from '../components/ui/Toast';
import MailshotIcon from '../components/ui/MailshotIcon';
import ReadAloudVoicePicker from '../components/ReadAloudVoicePicker';
import ConfirmDialog from '../components/common/ConfirmDialog';
import { ChevronDown, ChevronUp, GripHorizontal, ListMusic, MoreHorizontal, Play } from 'lucide-react';
import { openReadAloudStream, supportsReadAloudStreaming } from '../utils/streamReadAloud';
import { getStoredRecordings, isPreparingRecording, nextRecording, storeRecordings } from '../utils/readAloudQueue';
import { isDeleteKeyboardShortcut } from '../utils/mailActions';
import {
    clampReadSummaryPosition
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
    subject,
    preparing,
    onAudioError,
    onEnded,
    rate,
    setRate,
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
        <div className="px-4 pb-3">
            <audio
                ref={node => {
                    audioRef.current = node;
                    if (node) node.disableRemotePlayback = true;
                }}
                src={audioUrl || undefined}
                autoPlay={Boolean(audioUrl)}
                preload="auto"
                onLoadStart={() => { setCurrent(0); setDuration(0); setBuffering(true); }}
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
                onEnded={() => { setPlaying(false); setBuffering(false); onEnded(); }}
                onError={onAudioError}
            />

            <div className="flex items-center gap-3">
                <ReadAloudVoicePicker voices={voices} activeVoiceId={activeVoiceId} loading={voicesLoading} error={voicesError} onRetry={onRetryVoices} onSelect={onSelectVoice} />

                <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold" title={subject}>{subject || activeVoice?.name || 'Read summary'}</p>
                    <p className="truncate text-xs text-slate-400" role="status">
                        {preparing ? 'Preparing summary…' : buffering ? 'Buffering audio…' : streaming ? 'Streaming summary' : activeVoice?.name || 'Read summary'}
                    </p>
                </div>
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

        </div>
    );
};


const emptyQueue = { items: [], activeId: '', visible: false, finished: false };
const hasSavedRecording = item => item?.status === 'ready' && Boolean(item.job?.job_id);
const consumeDeleteShortcut = (event) => {
    if (!isDeleteKeyboardShortcut(event)) return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
};
const playerButton = 'grid h-9 w-9 shrink-0 place-items-center rounded-md text-slate-200 hover:bg-slate-700 focus-visible:outline focus-visible:outline-blue-300 disabled:opacity-40';

export const ReadSummaryProvider = ({ children }) => {
    const { isAuthenticated, activeAccountId, username } = useAuth();
    const storageKey = isAuthenticated && activeAccountId && username
        ? `mailshot:read-aloud:${username}:${activeAccountId}`
        : '';
    const [enabled, setEnabled] = useState(false);
    const [queue, setQueue] = useState(emptyQueue);
    const queueRef = useRef(emptyQueue);
    const [playback, setPlayback] = useState(null);
    const [media, setMedia] = useState(null);
    const [rate, setRate] = useState(1);
    const [expanded, setExpanded] = useState(false);
    const [minimized, setMinimized] = useState(false);
    const playlistId = useId();
    const [deleteTarget, setDeleteTarget] = useState(null);
    const deleteDialogOpen = Boolean(deleteTarget);
    const [toast, setToast] = useState({ open: false, message: '', severity: 'success' });
    const [contextMenu, setContextMenu] = useState(null);
    const [voices, setVoices] = useState([]);
    const [activeVoiceId, setActiveVoiceId] = useState('');
    const [voicesLoading, setVoicesLoading] = useState(false);
    const [voicesError, setVoicesError] = useState('');
    const panelRef = useRef(null);
    const reopenPlayerRef = useRef(null);
    const playlistToggleRef = useRef(null);
    const recordingDeleteTriggerRef = useRef(null);
    const menuRef = useRef(null);
    const dragRef = useRef(null);
    const changeQueue = useCallback((change) => {
        const next = change(queueRef.current);
        queueRef.current = next;
        setQueue(next);
    }, []);
    const [panelPosition, setPanelPosition] = useState(readStoredPanelPosition);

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
        panelRef.current?.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture?.(event.pointerId);
        const rect = panelRef.current.getBoundingClientRect();
        dragRef.current = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            origin: { x: rect.left, y: rect.top }
        };
    }, []);

    useEffect(() => {
        const onPointerMove = (event) => {
            const drag = dragRef.current;
            if (!drag || drag.pointerId !== event.pointerId) {
                return;
            }

            updatePanelPosition({
                x: drag.origin.x + event.clientX - drag.startX,
                y: drag.origin.y + event.clientY - drag.startY
            });
        };

        const onPointerUp = (event) => {
            if (dragRef.current?.pointerId !== event.pointerId) {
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
        if (!panelPosition || !queue.visible || minimized || !panelRef.current) return undefined;
        const onResize = () => {
            const clamped = clampReadSummaryPosition({ ...panelPosition, ...getPanelBounds() });
            if (clamped.x !== panelPosition.x || clamped.y !== panelPosition.y) setPanelPosition(clamped);
        };
        const observer = new ResizeObserver(onResize);
        observer.observe(panelRef.current);
        window.addEventListener('resize', onResize);
        return () => {
            observer.disconnect();
            window.removeEventListener('resize', onResize);
        };
    }, [getPanelBounds, minimized, panelPosition, queue.visible]);


    const refreshAvailability = useCallback(async () => {
        const result = isAuthenticated && getAuthToken() && await requestApi(API_URLS.getSettings, {}, '');
        setEnabled(Boolean(result?.data?.permissions?.read_aloud_enabled));
    }, [activeAccountId, isAuthenticated]);

    useEffect(() => {
        refreshAvailability();
        window.addEventListener('mailshot:settings-updated', refreshAvailability);
        return () => window.removeEventListener('mailshot:settings-updated', refreshAvailability);
    }, [refreshAvailability]);

    const reportError = useCallback((message) => {
        setToast({ open: true, message: typeof message === 'string' ? message : 'Could not prepare read summary', severity: 'error' });
    }, []);

    const advance = useCallback((emailId) => {
        changeQueue(state => {
            if (state.activeId !== emailId) return state;
            const nextId = nextRecording(state.items, emailId);
            return {
                ...state, activeId: nextId || emailId, finished: !nextId,
                items: state.items.map(item => item.emailId === emailId ? { ...item, played: true } : item)
            };
        });
    }, [changeQueue]);

    const prepareRecording = useCallback(async (item, force) => {
        const { emailId, token } = item;
        const current = () => queueRef.current.items.some(row => row.token === token && isPreparingRecording(row));
        const update = (fields) => changeQueue(state => ({
            ...state, items: state.items.map(row => row.token === token ? { ...row, ...fields } : row)
        }));

        let result = await requestApi(API_URLS.startReadAloud, { force }, emailId);
        while (current()) {
            const job = result.data;
            if (result.error || !isJobPayload(job) || job.status === 'error' || !job.job_id) {
                const error = result.error || job?.error || 'Could not prepare read summary';
                update({ status: 'error', error });
                if (queueRef.current.activeId === emailId) {
                    setExpanded(true);
                    advance(emailId);
                }
                return;
            }
            if (job.status === 'ready' && job.audio_url) {
                update({ job, status: 'ready' });
                return;
            }
            update({ job });
            await new Promise(resolve => window.setTimeout(resolve, POLL_MS));
            if (current()) result = await requestApi(API_URLS.getReadAloudJob, {}, job.job_id);
        }
    }, [advance, changeQueue]);

    const startReadSummary = useCallback((emailId, { subject, force = false } = {}) => {
        if (!emailId) return;
        const existing = queueRef.current.items.find(item => item.emailId === emailId);
        const replace = existing && (existing.status === 'error' || (force && !isPreparingRecording(existing)));
        if (queueRef.current.finished && queueRef.current.activeId === emailId) setPlayback(null);
        const item = {
            emailId, subject: subject || existing?.subject || '(no subject)',
            status: 'preparing', token: Symbol(emailId), played: false
        };
        changeQueue(state => ({
            ...state, visible: true, finished: false,
            activeId: state.finished || !state.activeId ? emailId : state.activeId,
            items: replace
                ? state.items.map(row => row.emailId === emailId ? item : row)
                : existing ? state.items : [...state.items, item]
        }));
        if (!existing || replace) prepareRecording(item, force);
        if (queueRef.current.items.length > 1) setExpanded(true);
    }, [changeQueue, prepareRecording]);

    const playRecording = useCallback((item) => {
        if (item.status === 'error') startReadSummary(item.emailId, { subject: item.subject });
        if (queueRef.current.activeId === item.emailId && playback && !queueRef.current.finished && item.status !== 'error') {
            panelRef.current?.querySelector('audio')?.play().catch(() => {});
            return;
        }
        setPlayback(null);
        changeQueue(state => ({ ...state, activeId: item.emailId, visible: true, finished: false }));
    }, [changeQueue, playback, startReadSummary]);

    const removeRecording = useCallback((emailId) => {
        changeQueue(state => ({
            ...state,
            activeId: state.activeId === emailId ? nextRecording(state.items, emailId) : state.activeId,
            finished: state.activeId === emailId ? false : state.finished,
            items: state.items.filter(item => item.emailId !== emailId)
        }));
    }, [changeQueue]);

    const active = queue.items.find(item => item.emailId === queue.activeId);
    useEffect(() => {
        if (!active || !queue.visible || active.status === 'error') {
            setPlayback(null);
            return;
        }
        if (playback?.token === active.token) return;
        const job = active.job;
        const canPlay = job?.audio_url || (job?.stream_url && supportsReadAloudStreaming());
        setPlayback(canPlay
            ? { token: active.token, job, emailId: active.emailId }
            : null);
    }, [active, playback, queue.visible]);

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

        const item = queueRef.current.items.find(row => row.emailId === queueRef.current.activeId);
        if (item && !isPreparingRecording(item)) {
            startReadSummary(item.emailId, { subject: item.subject, force: true });
        }
    }, [startReadSummary]);

    useEffect(() => {
        const items = storageKey ? getStoredRecordings(storageKey).map(item => ({
            ...item, token: Symbol(item.emailId)
        })) : [];
        changeQueue(() => ({ ...emptyQueue, items, storageKey }));
        setPlayback(null);
        setExpanded(false);
        setMinimized(false);
        setContextMenu(null);
        setDeleteTarget(null);
        if (isAuthenticated) loadVoices();
        for (const item of items.filter(isPreparingRecording)) prepareRecording(item, false);
        return () => { queueRef.current = emptyQueue; };
    }, [changeQueue, isAuthenticated, loadVoices, prepareRecording, storageKey]);

    useEffect(() => {
        if (storageKey && queue.storageKey === storageKey) storeRecordings(storageKey, queue.items);
    }, [queue.items, queue.storageKey, storageKey]);

    const closePlayer = () => {
        setPlayback(null);
        setMinimized(false);
        changeQueue(state => ({ ...state, activeId: '', visible: false, finished: false }));
    };

    const handlePlayerKey = (event) => {
        if (event.key !== 'Escape') {
            consumeDeleteShortcut(event);
            return;
        }
        if (event.defaultPrevented || !event.currentTarget.contains(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        setMinimized(true);
        window.requestAnimationFrame(() => reopenPlayerRef.current?.focus());
    };

    const reopenPlayer = () => {
        if (minimized) {
            setMinimized(false);
        } else {
            setExpanded(true);
            changeQueue(state => ({ ...state, visible: true }));
        }
        window.requestAnimationFrame(() => panelRef.current?.focus({ preventScroll: true }));
    };

    const openReadSummaryMenu = useCallback((event, emailId = '', subject = '') => {
        event.preventDefault();
        event.stopPropagation();
        const anchor = event.currentTarget;
        const rect = anchor.getBoundingClientRect();
        const point = event.type === 'contextmenu' && (event.clientX || event.clientY);
        setContextMenu({ emailId, subject, x: point ? event.clientX : rect.left, y: point ? event.clientY : rect.bottom, anchor });
    }, []);

    const dismissMenu = useCallback((restore = false) => {
        if (restore && contextMenu?.anchor.isConnected) contextMenu.anchor.focus();
        setContextMenu(null);
    }, [contextMenu]);

    useEffect(() => {
        if (!contextMenu) return undefined;
        menuRef.current?.querySelector('button:not(:disabled)')?.focus();
        const outside = event => { if (!menuRef.current?.contains(event.target)) dismissMenu(); };
        window.addEventListener('pointerdown', outside);
        return () => {
            window.removeEventListener('pointerdown', outside);
        };
    }, [contextMenu, dismissMenu]);

    const requestRecordingDeletion = (item) => {
        if (!hasSavedRecording(item)) return;
        recordingDeleteTriggerRef.current = document.activeElement;
        setDeleteTarget(item);
    };

    const handlePlaylistRowKey = (event, item) => {
        if (consumeDeleteShortcut(event)) {
            if (!event.repeat) requestRecordingDeletion(item);
            return;
        }
        if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;

        const row = event.currentTarget;
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            event.stopPropagation();
            const next = event.key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling;
            next?.focus();
        } else if (event.key === 'Enter' && event.target === row) {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) playRecording(item);
        }
    };

    useEffect(() => {
        if (!deleteDialogOpen) return undefined;
        window.addEventListener('keydown', consumeDeleteShortcut, true);
        return () => {
            window.removeEventListener('keydown', consumeDeleteShortcut, true);
            const trigger = recordingDeleteTriggerRef.current;
            window.requestAnimationFrame(() => {
                if (trigger?.isConnected) trigger.focus();
                else playlistToggleRef.current?.focus();
            });
        };
    }, [deleteDialogOpen]);

    const deleteRecording = async () => {
        const item = deleteTarget;
        if (!item || item.deleting) return;
        setDeleteTarget({ ...item, deleting: true });
        const result = await requestApi(API_URLS.deleteReadAloud, {}, { emailId: item.emailId, jobId: item.job.job_id });
        const current = queueRef.current.items.find(row => row.token === item.token);
        setDeleteTarget(target => target?.token === item.token ? null : target);
        if (!current) return;
        if (result.error) {
            reportError(result.error);
            return;
        }
        removeRecording(item.emailId);
    };

    const onAudioError = useCallback((source) => {
        if (queueRef.current.activeId !== source.emailId) return;
        const current = queueRef.current.items.find(row => row.token === source.token);
        if (!current) return;
        changeQueue(state => ({
            ...state,
            items: state.items.map(row => row.token === source.token ? { ...row, status: 'error' } : row)
        }));
        setPlayback(null);
        reportError('Could not play this recording. Select it to try again.');
        advance(source.emailId);
    }, [advance, changeQueue, reportError]);

    useEffect(() => {
        if (!playback) return undefined;
        const { job } = playback;
        const abort = new AbortController();
        let url = '';
        const load = async () => {
            if (job.stream_url) {
                const stream = openReadAloudStream(
                    () => fetchAuthorizedAudio(job.stream_url, abort.signal),
                    abort.signal
                );
                url = stream.url;
                setMedia({ playback, url, seekReady: false });
                await stream.finished;
                if (!abort.signal.aborted && job.recording_url) {
                    const saved = { job_id: job.job_id, status: 'ready', audio_url: job.recording_url };
                    changeQueue(state => ({
                        ...state,
                        items: state.items.map(item => item.token === playback.token
                            ? { ...item, job: saved, status: 'ready' } : item)
                    }));
                }
            } else {
                const response = await fetchAuthorizedAudio(job.audio_url, abort.signal);
                const blob = await response.blob();
                if (abort.signal.aborted) return;
                url = URL.createObjectURL(blob);
            }
            if (!abort.signal.aborted) setMedia({ playback, url, seekReady: true });
        };
        load().catch(() => {
            if (!abort.signal.aborted) onAudioError(playback);
        });
        return () => {
            abort.abort();
            if (url) URL.revokeObjectURL(url);
        };
    }, [changeQueue, onAudioError, playback]);

    const pendingEmailIds = useMemo(() => new Set(queue.items.filter(isPreparingRecording).map(item => item.emailId)), [queue.items]);
    const value = useMemo(() => ({
        enabled,
        pendingEmailIds,
        startReadSummary,
        openReadSummaryMenu,
        refreshAvailability
    }), [enabled, pendingEmailIds, startReadSummary, openReadSummaryMenu, refreshAvailability]);

    const activeMedia = playback && media?.playback === playback && playback.token === active?.token ? media : null;
    const menuItem = queue.items.find(item => item.emailId === contextMenu?.emailId);
    const menuOptions = contextMenu?.emailId ? [
        ...(menuItem ? [
            { label: 'Remove from queue', run: () => removeRecording(menuItem.emailId) },
            ...(hasSavedRecording(menuItem) ? [{ label: 'Delete saved audio', run: () => requestRecordingDeletion(menuItem) }] : [])
        ] : []),
        { label: 'Rebuild summary', disabled: isPreparingRecording(menuItem), run: () => startReadSummary(contextMenu.emailId, { subject: contextMenu.subject, force: true }) }
    ] : [
        ...(active && active.status !== 'error' ? [{
            label: 'Change voice',
            run: () => panelRef.current?.querySelector('button[title="Change voice"]')?.click()
        }] : []),
        { label: 'Dock bottom left', run: () => updatePanelPosition({ x: 16, y: window.innerHeight }, true) },
        { label: 'Dock bottom right', run: () => updatePanelPosition({ x: window.innerWidth, y: window.innerHeight }, true) }
    ];

    return (
        <ReadSummaryContext.Provider value={value}>
            {children}
            {(minimized || (!queue.visible && queue.items.length > 0)) && (
                <button ref={reopenPlayerRef} type="button" onClick={reopenPlayer}
                    className="fixed bottom-4 right-4 z-[80] flex items-center gap-2 rounded-lg bg-slate-900 px-3 py-2 text-sm text-white shadow-lg focus-visible:outline focus-visible:outline-blue-500">
                    <ListMusic size={18} aria-hidden="true" /> Open player ({queue.items.length})
                </button>
            )}
            {queue.visible && (
                <section ref={panelRef} aria-label="Read-aloud player" hidden={minimized} tabIndex={-1}
                    style={panelPosition && { left: panelPosition.x, top: panelPosition.y }}
                    className={'fixed z-[80] w-[min(24rem,calc(100vw-2rem))] rounded-2xl border border-slate-700 bg-slate-900 text-white shadow-2xl ' + (panelPosition ? '' : 'bottom-4 right-4')}
                    onContextMenu={openReadSummaryMenu} onKeyDown={handlePlayerKey}>
                    <div className="flex items-center gap-1 px-3 py-1">
                        <div onPointerDown={startPanelDrag} className="flex h-9 min-w-0 flex-1 touch-none cursor-grab items-center gap-2 font-semibold active:cursor-grabbing">
                            <GripHorizontal size={16} aria-hidden="true" className="shrink-0 text-slate-400" />
                            <span className="truncate text-sm">Read aloud</span>
                        </div>
                        <button ref={playlistToggleRef} type="button" aria-expanded={expanded} aria-controls={playlistId} onClick={() => setExpanded(open => !open)}
                            className="flex h-9 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-slate-100 hover:bg-slate-700 focus-visible:outline focus-visible:outline-blue-300">
                            Playlist ({queue.items.length}) {expanded ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
                        </button>
                        <button type="button" aria-label="Player options" aria-haspopup="menu" className={playerButton} onClick={openReadSummaryMenu}>
                            <MoreHorizontal size={18} aria-hidden="true" />
                        </button>
                        <IconButton label="Close player" size="sm" onClick={closePlayer} className={playerButton}>
                            <MailshotIcon name="close" size={20} />
                        </IconButton>
                    </div>
                    {active && active.status !== 'error' && (
                        <ReadSummaryPlayer
                            key={active.emailId}
                            subject={active.subject}
                            audioUrl={activeMedia?.url || ''}
                            streaming={Boolean(playback?.job.stream_url && !activeMedia?.seekReady)}
                            seekReady={Boolean(activeMedia?.seekReady)}
                            preparing={!activeMedia && isPreparingRecording(active)}
                            onAudioError={() => { if (activeMedia) onAudioError(playback); }}
                            onEnded={() => advance(active.emailId)}
                            rate={rate}
                            setRate={setRate}
                            voices={voices}
                            activeVoiceId={activeVoiceId}
                            onSelectVoice={selectVoice}
                            voicesLoading={voicesLoading}
                            voicesError={voicesError}
                            onRetryVoices={loadVoices}
                        />
                    )}
                    <ul id={playlistId} hidden={!expanded} aria-label="Read-aloud playlist" className="max-h-[min(15rem,35dvh)] overflow-y-auto rounded-b-2xl border-t border-slate-700 bg-slate-950 py-1">
                        {queue.items.length === 0 && <li className="px-4 py-3 text-sm text-slate-300">Click an email’s headphones to add it.</li>}
                        {queue.items.map(item => (
                            <li key={item.emailId} tabIndex={0} aria-current={item.emailId === queue.activeId ? 'true' : undefined}
                                aria-keyshortcuts={hasSavedRecording(item)
                                    ? 'ArrowUp ArrowDown Enter Delete Backspace'
                                    : 'ArrowUp ArrowDown Enter'}
                                className={'flex items-center gap-1 px-2 focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-blue-300 ' + (item.emailId === queue.activeId ? 'bg-blue-950/70' : 'hover:bg-slate-900')}
                                onClick={event => { if (!event.target.closest('button')) event.currentTarget.focus(); }}
                                onKeyDown={event => handlePlaylistRowKey(event, item)}
                                onContextMenu={event => openReadSummaryMenu(event, item.emailId, item.subject)}>
                                <button type="button" className={playerButton} aria-label={(item.status === 'error' ? 'Retry ' : 'Play ') + item.subject}
                                    onClick={() => playRecording(item)}>
                                    {item.status === 'preparing' ? <MailshotIcon name="refresh" size={16} active /> : <Play size={15} aria-hidden="true" />}
                                </button>
                                <div className="min-w-0 flex-1 py-1" onDoubleClick={() => playRecording(item)}>
                                    <p className="truncate text-sm" title={item.subject}>{item.subject}</p>
                                    <p className="text-xs text-slate-400" title={typeof item.error === 'string' ? item.error : undefined}>
                                        {item.status === 'preparing'
                                            ? (item.emailId === active?.emailId && activeMedia?.url ? 'Streaming' : 'Preparing')
                                            : item.status === 'error' ? 'Could not prepare' : item.played ? 'Played' : 'Ready'}
                                    </p>
                                </div>
                                <button type="button" className={playerButton} aria-label={'Options for ' + item.subject} aria-haspopup="menu"
                                    onClick={event => openReadSummaryMenu(event, item.emailId, item.subject)}>
                                    <MoreHorizontal size={18} aria-hidden="true" />
                                </button>
                            </li>
                        ))}
                    </ul>
                </section>
            )}
            {contextMenu && (
                <div ref={menuRef} role="menu" aria-label={contextMenu.emailId ? 'Recording options' : 'Player options'}
                    className="fixed z-[90] w-48 rounded-lg border border-slate-600 bg-slate-900 py-1 text-white shadow-xl"
                    style={{ left: Math.max(8, Math.min(contextMenu.x, window.innerWidth - 200)), top: Math.max(8, Math.min(contextMenu.y, window.innerHeight - menuOptions.length * 36 - 16)) }}
                    onKeyDown={event => {
                        if (event.key === 'Escape') {
                            event.preventDefault();
                            event.stopPropagation();
                            if (!event.repeat) dismissMenu(true);
                            return;
                        }
                        if (consumeDeleteShortcut(event)) {
                            if (!event.repeat && hasSavedRecording(menuItem)) {
                                dismissMenu(true);
                                requestRecordingDeletion(menuItem);
                            }
                            return;
                        }
                        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
                        event.preventDefault();
                        const buttons = Array.from(event.currentTarget.querySelectorAll('button:not(:disabled)'));
                        const index = buttons.indexOf(document.activeElement);
                        buttons[(index + (event.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length]?.focus();
                    }}>
                    {menuOptions.map(({ label, run, disabled }) => (
                        <button key={label} type="button" role="menuitem" disabled={disabled}
                            className="block min-h-9 w-full px-3 text-left text-sm hover:bg-slate-700 focus:bg-slate-700 disabled:opacity-50"
                            onClick={() => { dismissMenu(true); run(); }}>{label}</button>
                    ))}
                </div>
            )}
            <ConfirmDialog open={deleteDialogOpen} title="Delete saved audio?"
                message="Mailshot will remove this recording. You can generate it again from the email."
                confirmLabel="Delete audio" onConfirm={deleteRecording}
                onCancel={() => { if (!deleteTarget?.deleting) setDeleteTarget(null); }} loading={Boolean(deleteTarget?.deleting)} />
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
