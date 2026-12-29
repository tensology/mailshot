import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams, useNavigate } from 'react-router-dom';
import useApi from '../hooks/useApi';
import { API_URLS } from '../services/api.urls';
import { routes } from '../routes/routes';
import Email from './Email';
import NoMails from './common/NoMails';
import { EMPTY_TABS } from '../constants/constant';
import {
    readEmailListCache,
    writeEmailListCache,
    removeEmailsFromListCache,
    clearEmailListCache,
    consumeActionError,
    consumeActionNotice,
    requestMailboxCountsRefresh,
    restoreEmailsToListCache,
    emitEmailsRestored,
    markEmailReadInCache
} from '../utils/emailListCache';
import { prefetchThreadsBatch } from '../utils/threadCache';
import { MAILBOX_REALTIME_EVENT } from '../hooks/useMailboxRealtime';
import ConfirmDialog from './common/ConfirmDialog';
import Button from './ui/Button';
import IconButton from './ui/IconButton';
import Spinner from './ui/Spinner';
import MoveToLabelMenu from './MoveToLabelMenu';
import Toast from './ui/Toast';
import MailshotIcon from './ui/MailshotIcon';
import { getLabelDisplayName } from '../utils/labels';
import { useLabels } from '../context/LabelsContext';
import { useCompose } from '../context/ComposeContext';
import { formatAddressListLabel } from '../utils/emailFormatter';
import { useReadSummary } from '../context/ReadSummaryContext';
import { useAuth } from '../context/AuthContext';
import { useUndoDelete } from '../context/UndoDeleteContext';
import { requestDesktopNotifications } from '../utils/desktopNotifications';
import {
    buildReadTogglePayload,
    getArchiveToggleAction,
    getDeleteSelectionIds,
    getSectionOnlySearchLabel,
    hasActiveMailSelection,
    getEmailMailboxType,
    resolveSearchMailboxType
} from '../utils/mailActions';

const SYNC_TYPES = new Set(['allmail', 'inbox', 'starred', 'bin']);
const PAGE_SIZE = 50;
const BACKGROUND_SYNC_MS = 60000;

const getEmailSelectionIds = (email) => (
    Array.isArray(email.thread_ids) && email.thread_ids.length > 0
        ? email.thread_ids
        : [email._id]
);

const emailMatchesRemoval = (email, idsToRemove) => {
    const threadIds = getEmailSelectionIds(email);
    return threadIds.some((id) => idsToRemove.includes(id));
};

const htmlToPlainText = (html = '') => {
    const container = document.createElement('div');
    container.innerHTML = html;
    return (container.innerText || container.textContent || '').trim();
};

const getListSenderName = (email, activeTab) => {
    const isDraft = activeTab === 'drafts' || email.type === 'drafts';
    if (isDraft) {
        return email.to ? formatAddressListLabel(email.to) : '(no recipient)';
    }
    if (email.type === 'sent') {
        return formatAddressListLabel(email.to);
    }
    return formatAddressListLabel(email.from);
};

const normalizeEmailListResponse = (data) => {
    if (Array.isArray(data)) {
        return {
            emails: data,
            total: data.length,
            page: 1,
            total_pages: 1
        };
    }

    return {
        emails: Array.isArray(data?.emails) ? data.emails : [],
        total: Number(data?.total) || 0,
        page: Number(data?.page) || 1,
        total_pages: Number(data?.total_pages) || 1
    };
};

const tabTitles = {
    inbox: 'Inbox',
    starred: 'Starred',
    snoozed: 'Snoozed',
    sent: 'Sent',
    drafts: 'Drafts',
    bin: 'Bin',
    spam: 'Spam',
    allmail: 'All Mail',
    archived: 'Archived'
};

const buildEmptyMessage = ({ searchFilter, participantFilter, labelFilter, listTitle, activeTab }) => {
    if (searchFilter) {
        return { heading: 'No messages found', subHeading: `No results for "${searchFilter}"` };
    }

    if (participantFilter) {
        return { heading: `No mail with ${participantFilter}`, subHeading: `No messages involving ${participantFilter}.` };
    }

    if (labelFilter) {
        return { heading: `No mail in ${listTitle}`, subHeading: `No messages are currently in the ${listTitle} label.` };
    }

    return {
        heading: `No mail in ${listTitle}`,
        subHeading: EMPTY_TABS[activeTab]?.subHeading || `No messages are currently in ${listTitle}.`
    };
};

const Emails = () => {
    const { type } = useParams();
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const activeTab = EMPTY_TABS[type] ? type : 'inbox';
    const { openComposeDraft } = useCompose();
    const draftLoadsInFlight = useRef(new Set());
    const {
        enabled: readSummaryEnabled,
        pendingEmailIds: readSummaryPendingEmailIds,
        startReadSummary,
        openReadSummaryMenu
    } = useReadSummary();
    const { isSuperuser } = useAuth();
    const { showUndoDelete } = useUndoDelete();
    const labelFilter = searchParams.get('label') || '';
    const searchFilter = searchParams.get('search') || '';
    const participantFilter = searchParams.get('participant') || '';
    const unreadFilter = searchParams.get('unread') === 'true';
    // Prefer section_only; keep reading legacy inbox_only links.
    const sectionOnlySearch = searchParams.get('section_only') === 'true'
        || searchParams.get('inbox_only') === 'true';
    const [page, setPage] = useState(1);
    const listMailboxType = resolveSearchMailboxType({
        searchFilter,
        sectionOnly: sectionOnlySearch,
        activeTab
    });
    const isPermanentDelete = listMailboxType === 'bin';
    const listCacheParams = {
        activeTab: listMailboxType,
        labelFilter,
        searchFilter,
        participantFilter,
        unreadFilter,
        sectionOnly: sectionOnlySearch,
        page
    };

    const [starredEmail, setStarredEmail] = useState(false);
    const [selectedEmails, setSelectedEmails] = useState([]);
    const [allMatchingSelected, setAllMatchingSelected] = useState(false);
    const [highlightedEmail, setHighlightedEmail] = useState('');
    const [deleteTargetIds, setDeleteTargetIds] = useState([]);
    const [loadError, setLoadError] = useState('');
    const [emails, setEmails] = useState(() => readEmailListCache(listCacheParams) || []);
    const [isFetching, setIsFetching] = useState(false);
    const [isSyncing, setIsSyncing] = useState(false);
    const [hasCache, setHasCache] = useState(() => Boolean(readEmailListCache(listCacheParams)?.length));
    const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
    const [totalPages, setTotalPages] = useState(1);
    const [totalEmails, setTotalEmails] = useState(0);
    const [syncError, setSyncError] = useState('');
    const [syncNotice, setSyncNotice] = useState('');
    const [snackbar, setSnackbar] = useState({ open: false, message: '', severity: 'success' });
    const [searchInput, setSearchInput] = useState(searchFilter);

    const { labels: availableLabels, labelNameMap } = useLabels();

    const getEmailsService = useApi(API_URLS.getEmailFromType);
    const getEmailByIdService = useApi(API_URLS.getEmailById);
    const syncMailboxService = useApi(API_URLS.syncMailbox);
    const deleteEmailsService = useApi(API_URLS.deleteEmails);
    const moveEmailsToBin = useApi(API_URLS.moveEmailsToBin);
    const restoreEmailsFromBin = useApi(API_URLS.restoreEmailsFromBin);
    const archiveEmailsService = useApi(API_URLS.archiveEmails);
    const restoreArchivedEmailsService = useApi(API_URLS.restoreArchivedEmails);
    const markSpamEmailsService = useApi(API_URLS.markSpamEmails);
    const restoreSpamEmailsService = useApi(API_URLS.restoreSpamEmails);
    const muteEmailsService = useApi(API_URLS.muteEmails);
    const snoozeEmailsService = useApi(API_URLS.snoozeEmails);
    const wakeSnoozedEmailsService = useApi(API_URLS.wakeSnoozedEmails);
    const toggleReadService = useApi(API_URLS.toggleReadMail);
    const toggleStarredService = useApi(API_URLS.toggleStarredMails);
    const startSummarizeAllService = useApi(API_URLS.startSummarizeAll);
    const getSummarizeAllStatusService = useApi(API_URLS.getSummarizeAllStatus);

    const [summarizeAllActive, setSummarizeAllActive] = useState(false);
    const [summarizeProgress, setSummarizeProgress] = useState({ total: 0, processed: 0, failed: 0 });

    const syncRequestId = useRef(0);
    const listRequestId = useRef(0);
    const syncNoticeTimer = useRef(null);
    const selectionAnchorIndex = useRef(null);
    const pendingFocusPosition = useRef(null);
    const pendingFocusEmailId = useRef(null);

    const focusEmailRow = (emailId) => {
        window.requestAnimationFrame(() => {
            const escapedId = window.CSS?.escape ? window.CSS.escape(emailId) : String(emailId).replace(/"/g, '\\"');
            document.querySelector(`[data-email-row-id="${escapedId}"]`)?.focus();
        });
    };

    const fetchEmailList = useCallback(async ({ silent = false, pageOverride, requestId } = {}) => {
        const activeRequestId = requestId ?? ++listRequestId.current;
        const listPage = pageOverride ?? page;
        const cacheParams = {
            activeTab: listMailboxType,
            labelFilter,
            searchFilter,
            participantFilter,
            unreadFilter,
            sectionOnly: sectionOnlySearch,
            page: listPage
        };
        if (!silent) {
            setIsFetching(true);
        }

        const query = {
            page: listPage,
            limit: PAGE_SIZE,
            ...(labelFilter ? { label: labelFilter } : {}),
            ...(searchFilter ? { search: searchFilter } : {}),
            ...(participantFilter ? { participant: participantFilter } : {}),
            ...(unreadFilter ? { unread: 'true' } : {})
        };
        const fetchResult = await getEmailsService.call(query, listMailboxType, { silent: true });

        if (!silent) {
            setIsFetching(false);
        }

        if (activeRequestId !== listRequestId.current) {
            return false;
        }

        if (fetchResult.error) {
            setLoadError(fetchResult.error);
            setEmails([]);
            setTotalEmails(0);
            setTotalPages(1);
            return false;
        }

        const normalized = normalizeEmailListResponse(fetchResult.data);
        setEmails(normalized.emails);
        setTotalEmails(normalized.total);
        setTotalPages(normalized.total_pages);
        setLoadError('');
        writeEmailListCache(cacheParams, normalized.emails);
        setHasCache(true);
        if (listMailboxType !== 'drafts' && normalized.emails.length > 0) {
            prefetchThreadsBatch(normalized.emails.slice(0, 6).map((item) => item._id), 5);
        }
        return true;
    }, [listMailboxType, labelFilter, searchFilter, participantFilter, unreadFilter, sectionOnlySearch, getEmailsService, page]);

    const runMailboxSync = useCallback(async ({ silent = true, listPage, listRequestId: listRequestIdOverride } = {}) => {
        if (searchFilter || participantFilter || unreadFilter || !SYNC_TYPES.has(activeTab)) {
            return { ok: true };
        }

        const requestId = ++syncRequestId.current;
        setIsSyncing(true);
        if (!silent) {
            setSyncError('');
        }

        const syncResult = await syncMailboxService.call({}, '', { silent: true });

        if (requestId !== syncRequestId.current) {
            return { ok: false };
        }

        setIsSyncing(false);

        const syncPayload = syncResult.data;
        const errorMessage = syncResult.error
            || (syncPayload && typeof syncPayload === 'object' && syncPayload.error ? String(syncPayload.error) : '');

        if (errorMessage) {
            setSyncError(errorMessage);
            setSyncNotice('');
            if (!hasCache && emails.length === 0) {
                setLoadError(errorMessage);
            }
            return { ok: false, error: errorMessage };
        }

        const syncedCount = Number(syncPayload?.synced) || 0;
        const skippedCount = Number(syncPayload?.skipped) || 0;

        setSyncError('');
        if (syncedCount > 0 || !silent) {
            await fetchEmailList({
                silent: true,
                pageOverride: listPage,
                requestId: listRequestIdOverride ?? listRequestId.current
            });
        }

        return {
            ok: true,
            synced: syncedCount,
            skipped: skippedCount,
            synced_at: syncPayload?.synced_at || null
        };
    }, [activeTab, emails.length, fetchEmailList, hasCache, participantFilter, searchFilter, syncMailboxService, unreadFilter]);

    const syncInBackground = useCallback(() => runMailboxSync({ silent: true }), [runMailboxSync]);

    const loadEmails = useCallback(async () => {
        const requestId = ++listRequestId.current;
        setLoadError('');
        setSyncError('');

        const cachedEmails = readEmailListCache(listCacheParams);
        if (cachedEmails?.length) {
            setEmails(cachedEmails);
            setHasCache(true);
        } else {
            setEmails([]);
            setHasCache(false);
        }

        await fetchEmailList({
            silent: Boolean(cachedEmails?.length),
            requestId
        });
    }, [activeTab, labelFilter, searchFilter, participantFilter, unreadFilter, sectionOnlySearch, listCacheParams, fetchEmailList]);

    const handleToggleStar = useCallback(async (emailId, nextStarred) => {
        setEmails((current) => {
            const updated = current.map((item) => (
                item._id === emailId ? { ...item, starred: nextStarred } : item
            ));
            const filtered = activeTab === 'starred' && !nextStarred
                ? updated.filter((item) => item._id !== emailId)
                : updated;
            writeEmailListCache(listCacheParams, filtered);
            return filtered;
        });

        const result = await toggleStarredService.call({ id: emailId, value: nextStarred }, '', { silent: true });
        if (result.error) {
            fetchEmailList({ silent: true });
            return;
        }
        requestMailboxCountsRefresh();
    }, [activeTab, fetchEmailList, listCacheParams, toggleStarredService]);

    const showSyncNotice = useCallback((message) => {
        setSyncNotice(message);
        if (syncNoticeTimer.current) {
            clearTimeout(syncNoticeTimer.current);
        }
        syncNoticeTimer.current = setTimeout(() => {
            setSyncNotice('');
        }, 4000);
    }, []);

    const showActionToast = useCallback((message, severity = 'success') => {
        setSnackbar({ open: true, message, severity });
    }, []);

    const offerBinUndo = useCallback(({
        count,
        ids,
        restoredEmails = [],
        previousEmails,
        previousTotal,
        previousPage,
        cacheParams,
        refreshOnUndo = false
    }) => {
        const message = count === 1 ? 'Message moved to Bin' : `${count} messages moved to Bin`;

        showUndoDelete({
            message,
            restore: async () => {
                const result = await restoreEmailsFromBin.call(ids);

                if (result.error) {
                    showActionToast(result.error, 'error');
                    throw new Error(result.error);
                }

                if (refreshOnUndo) {
                    setPage(previousPage || 1);
                    await fetchEmailList({ silent: true, pageOverride: previousPage || 1 });
                } else {
                    setEmails(previousEmails);
                    setTotalEmails(previousTotal);
                    setPage(previousPage);
                    writeEmailListCache(cacheParams, previousEmails);
                    restoreEmailsToListCache(restoredEmails);
                }

                requestMailboxCountsRefresh();
                showActionToast(count === 1 ? 'Message restored' : `${count} messages restored`);
            }
        });
    }, [fetchEmailList, restoreEmailsFromBin, showActionToast, showUndoDelete]);

    const offerArchiveUndo = useCallback(({
        count,
        ids = [],
        action,
        previousEmails,
        previousTotal,
        previousPage,
        cacheParams
    }) => {
        const undoService = action?.archived ? archiveEmailsService : restoreArchivedEmailsService;
        const message = count === 1
            ? `Message ${action?.pastTense || 'archived'}`
            : `${count} messages ${action?.pastTense || 'archived'}`;

        showUndoDelete({
            message,
            restore: async () => {
                const result = await undoService.call(ids);

                if (result.error) {
                    showActionToast(result.error, 'error');
                    throw new Error(result.error);
                }

                if (Array.isArray(previousEmails) && cacheParams) {
                    setEmails(previousEmails);
                    setTotalEmails(previousTotal);
                    setPage(previousPage);
                    writeEmailListCache(cacheParams, previousEmails);
                } else {
                    await fetchEmailList({ silent: true, pageOverride: previousPage || page });
                }

                clearBulkSelection();
                clearEmailListCache();
                requestMailboxCountsRefresh();
                const undoLabel = action?.archived ? 'Unarchive undone' : 'Archive undone';
                showActionToast(count === 1 ? undoLabel : `${undoLabel} for ${count} messages`);
            }
        });
    }, [
        archiveEmailsService,
        fetchEmailList,
        page,
        restoreArchivedEmailsService,
        showActionToast,
        showUndoDelete
    ]);

    useEffect(() => {
        const onEmailsRestored = (event) => {
            const restored = Array.isArray(event.detail?.emails) ? event.detail.emails : [];
            if (!restored.length || activeTab !== 'inbox') {
                return;
            }

            setEmails((current) => {
                const restoredIds = new Set(restored.map((email) => email._id));
                const kept = current.filter((email) => !restoredIds.has(email._id));
                const merged = [...restored, ...kept].sort((left, right) => new Date(right.date) - new Date(left.date));
                writeEmailListCache(listCacheParams, merged);
                return merged;
            });
            setTotalEmails((count) => Math.max(count, restored.length));
        };

        window.addEventListener('mailshot:emails-restored', onEmailsRestored);
        return () => window.removeEventListener('mailshot:emails-restored', onEmailsRestored);
    }, [activeTab, listCacheParams]);

    const refreshMailbox = useCallback(async () => {
        clearEmailListCache();
        setSyncNotice('');
        setSyncError('');

        if (page !== 1) {
            setPage(1);
        }

        const result = await runMailboxSync({ silent: false, listPage: 1 });
        if (!result.ok) {
            return;
        }

        if (result.synced > 0) {
            showSyncNotice(`${result.synced} new message${result.synced === 1 ? '' : 's'}`);
            return;
        }

        showSyncNotice('Up to date');
    }, [page, runMailboxSync, showSyncNotice]);

    useEffect(() => {
        const onActionNotice = (event) => {
            showActionToast(event.detail.message);
        };
        const onActionError = (event) => {
            showActionToast(event.detail.message, 'error');
        };

        window.addEventListener('mailshot:action-notice', onActionNotice);
        window.addEventListener('mailshot:action-error', onActionError);

        const actionNotice = consumeActionNotice();
        if (actionNotice) {
            showActionToast(actionNotice);
        }

        const actionError = consumeActionError();
        if (actionError) {
            showActionToast(actionError, 'error');
        }

        return () => {
            window.removeEventListener('mailshot:action-notice', onActionNotice);
            window.removeEventListener('mailshot:action-error', onActionError);
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        if (activeTab !== 'drafts') {
            return undefined;
        }

        const onDraftSaved = () => {
            fetchEmailList({ silent: true });
        };

        window.addEventListener('mailshot:draft-saved', onDraftSaved);
        return () => window.removeEventListener('mailshot:draft-saved', onDraftSaved);
    }, [activeTab, fetchEmailList]);

    useEffect(() => {
        loadEmails();
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeTab, labelFilter, searchFilter, participantFilter, unreadFilter, sectionOnlySearch, starredEmail, page]);

    useEffect(() => {
        if (pendingFocusEmailId.current && emails.length > 0) {
            const nextEmail = emails.find((email) => email._id === pendingFocusEmailId.current);
            pendingFocusEmailId.current = null;
            if (nextEmail?._id) {
                setHighlightedEmail(nextEmail._id);
                focusEmailRow(nextEmail._id);
            }
            return;
        }

        if (!pendingFocusPosition.current || emails.length === 0) {
            return;
        }

        const nextIndex = pendingFocusPosition.current === 'last' ? emails.length - 1 : 0;
        const nextEmail = emails[nextIndex];
        pendingFocusPosition.current = null;
        if (nextEmail?._id) {
            setHighlightedEmail(nextEmail._id);
            focusEmailRow(nextEmail._id);
        }
    }, [emails]);

    useEffect(() => {
        const onRealtimeChange = (event) => {
            const kind = event.detail?.kind || '';
            if (kind === 'sync' || kind === 'delete' || kind === 'bin' || kind === 'archive' || kind === 'unarchive' || kind === 'spam' || kind === 'snooze' || kind === 'wake') {
                fetchEmailList({ silent: true });
            }
        };

        window.addEventListener(MAILBOX_REALTIME_EVENT, onRealtimeChange);
        return () => window.removeEventListener(MAILBOX_REALTIME_EVENT, onRealtimeChange);
    }, [fetchEmailList]);

    useEffect(() => {
        if (searchFilter || participantFilter || unreadFilter || !SYNC_TYPES.has(activeTab)) {
            return undefined;
        }

        const intervalId = setInterval(() => {
            fetchEmailList({ silent: true });
        }, BACKGROUND_SYNC_MS);

        return () => clearInterval(intervalId);
    }, [activeTab, fetchEmailList, participantFilter, searchFilter, unreadFilter]);

    useEffect(() => {
        setSearchInput(searchFilter);
    }, [searchFilter]);

    useEffect(() => () => {
        if (syncNoticeTimer.current) {
            clearTimeout(syncNoticeTimer.current);
        }
    }, []);

    useEffect(() => {
        setSelectedEmails([]);
        setAllMatchingSelected(false);
        setHighlightedEmail('');
        setConfirmDeleteOpen(false);
        setDeleteTargetIds([]);
        setPage(1);
        setTotalEmails(0);
        setTotalPages(1);
    }, [activeTab, labelFilter, searchFilter, participantFilter, unreadFilter, sectionOnlySearch]);

    const listTitle = searchFilter
        ? (sectionOnlySearch
            ? `${tabTitles[activeTab] || 'Section'} search: ${searchFilter}`
            : `Search all mail: ${searchFilter}`)
        : participantFilter
            ? `Mail with ${participantFilter}`
            : labelFilter
                ? getLabelDisplayName(labelFilter, labelNameMap)
                : tabTitles[activeTab] || 'Mail';
    const selectionScopeLabel = searchFilter
        ? `this search`
        : labelFilter
            ? `the ${listTitle} label`
            : listTitle;

    const updateListSearchParams = (updates = {}) => {
        const next = new URLSearchParams(searchParams);
        Object.entries(updates).forEach(([key, value]) => {
            if (value === undefined || value === null || value === '' || value === false) {
                next.delete(key);
                return;
            }
            next.set(key, String(value));
        });
        setPage(1);
        setSearchParams(next);
    };

    const submitSearch = (event) => {
        event.preventDefault();
        updateListSearchParams({ search: searchInput.trim() });
    };

    const clearSearch = () => {
        setSearchInput('');
        updateListSearchParams({ search: '', section_only: '', inbox_only: '' });
    };

    const toggleSectionOnlySearch = () => {
        updateListSearchParams({
            section_only: sectionOnlySearch ? '' : 'true',
            inbox_only: ''
        });
    };

    const toggleUnreadFilter = () => {
        updateListSearchParams({ unread: unreadFilter ? '' : 'true' });
    };

    const handleSummarizeAll = async () => {
        const result = await startSummarizeAllService.call({});
        if (result.error) {
            setSnackbar({ open: true, message: result.error, severity: 'error' });
            return;
        }

        const status = result.data || {};
        setSummarizeProgress(status);
        setSummarizeAllActive(Boolean(status.active || status.queued > 0));
        setSnackbar({
            open: true,
            message: status.queued > 0
                ? `Queued ${status.queued} emails for summary and speech`
                : 'All inbox emails are already summarized',
            severity: 'success'
        });
    };

    useEffect(() => {
        if (!summarizeAllActive || !readSummaryEnabled) {
            return undefined;
        }

        const interval = window.setInterval(async () => {
            const result = await getSummarizeAllStatusService.call({}, '', { silent: true });
            if (result.error) {
                return;
            }

            const status = result.data || {};
            setSummarizeProgress(status);
            fetchEmailList({ silent: true });

            if (!status.active) {
                setSummarizeAllActive(false);
                setSnackbar({
                    open: true,
                    message: status.failed > 0
                        ? `Summarize all finished with ${status.failed} failures`
                        : 'Summarize all finished',
                    severity: status.failed > 0 ? 'error' : 'success'
                });
            }
        }, 4000);

        return () => window.clearInterval(interval);
    }, [summarizeAllActive, readSummaryEnabled, fetchEmailList, getSummarizeAllStatusService]);

    const showBlockingLoader = emails.length === 0 && (isFetching || isSyncing);
    const pageSelectionIds = emails.flatMap(getEmailSelectionIds);
    const hasSelection = hasActiveMailSelection({ selectedEmails, allMatchingSelected });
    const allSelected = allMatchingSelected || (pageSelectionIds.length > 0 && pageSelectionIds.every((id) => selectedEmails.includes(id)));
    const someSelected = !allMatchingSelected && pageSelectionIds.some((id) => selectedEmails.includes(id)) && !allSelected;
    const selectionCount = allMatchingSelected ? totalEmails : selectedEmails.length;
    const canSelectAllMatching = allSelected && !allMatchingSelected && totalEmails > emails.length;
    const isRefreshing = isFetching || isSyncing;
    const senderColumnWidthCh = Math.min(30, Math.max(
        14,
        ...emails.map((email) => getListSenderName(email, activeTab).length)
    ) + 1);

    const selectAllEmails = (event) => {
        if (event.target.checked) {
            setSelectedEmails(emails.flatMap(getEmailSelectionIds));
        } else {
            setSelectedEmails([]);
            setAllMatchingSelected(false);
        }
        selectionAnchorIndex.current = null;
    };

    const selectRangeFromAnchor = (toIndex) => {
        setAllMatchingSelected(false);
        const fromIndex = selectionAnchorIndex.current ?? toIndex;
        const start = Math.min(fromIndex, toIndex);
        const end = Math.max(fromIndex, toIndex);
        const rangeIds = emails.slice(start, end + 1).flatMap(getEmailSelectionIds);
        setSelectedEmails((current) => [...new Set([...current, ...rangeIds])]);
    };

    const handleRowSelect = (email, index, event) => {
        setHighlightedEmail(email._id);
    };

    const handleCheckboxSelect = (email, index, event) => {
        if (allMatchingSelected) {
            const threadIds = getEmailSelectionIds(email);
            setAllMatchingSelected(false);
            setSelectedEmails(pageSelectionIds.filter((id) => !threadIds.includes(id)));
            selectionAnchorIndex.current = index;
            return;
        }

        setAllMatchingSelected(false);
        if (event.shiftKey) {
            selectRangeFromAnchor(index);
            return;
        }

        const threadIds = getEmailSelectionIds(email);
        const allSelected = threadIds.every((id) => selectedEmails.includes(id));

        setSelectedEmails((current) => (
            allSelected
                ? current.filter((id) => !threadIds.includes(id))
                : [...new Set([...current, ...threadIds])]
        ));
        selectionAnchorIndex.current = index;
    };

    const requestDeleteSelectedEmails = () => {
        if (!hasSelection) {
            return;
        }
        setDeleteTargetIds(allMatchingSelected ? [] : [...selectedEmails]);
        setConfirmDeleteOpen(true);
    };

    const handleKeyboardDelete = (email) => {
        if (confirmDeleteOpen) {
            return;
        }
        if (hasSelection) {
            requestDeleteSelectedEmails();
            return;
        }
        setDeleteTargetIds(getEmailSelectionIds(email));
        setConfirmDeleteOpen(true);
    };

    const buildBulkScope = () => ({
        all: true,
        type: listMailboxType,
        label: labelFilter,
        search: searchFilter,
        participant: participantFilter,
        unread: unreadFilter
    });

    const getBulkPayload = () => (
        allMatchingSelected
            ? { scope: buildBulkScope() }
            : selectedEmails
    );

    const clearBulkSelection = () => {
        setSelectedEmails([]);
        setAllMatchingSelected(false);
    };

    const handleKeyboardNavigate = (index, direction) => {
        const nextIndex = index + direction;
        if (nextIndex >= 0 && nextIndex < emails.length) {
            const nextEmail = emails[nextIndex];
            setHighlightedEmail(nextEmail._id);
            focusEmailRow(nextEmail._id);
            return;
        }

        if (direction > 0 && page < totalPages) {
            pendingFocusPosition.current = 'first';
            setPage((value) => Math.min(totalPages, value + 1));
            return;
        }

        if (direction < 0 && page > 1) {
            pendingFocusPosition.current = 'last';
            setPage((value) => Math.max(1, value - 1));
        }
    };

    useEffect(() => {
        const onKeyDown = (event) => {
            if (event.defaultPrevented || confirmDeleteOpen) {
                return;
            }

            const key = event.key.toLowerCase();
            const tag = String(event.target?.tagName || '').toLowerCase();
            if ((tag === 'input' && event.target.type !== 'checkbox') || tag === 'textarea' || event.target?.isContentEditable) {
                return;
            }
            if ((key === 'delete' || key === 'backspace') && hasSelection) {
                event.preventDefault();
                requestDeleteSelectedEmails();
                return;
            }
            if (tag === 'input') {
                return;
            }
            if (key === 'c' && !event.metaKey && !event.ctrlKey) {
                event.preventDefault();
                openComposeDraft({});
                return;
            }
            if (key === 'j') {
                event.preventDefault();
                const index = emails.findIndex((email) => email._id === highlightedEmail);
                handleKeyboardNavigate(index >= 0 ? index : -1, 1);
                return;
            }
            if (key === 'k') {
                event.preventDefault();
                const index = emails.findIndex((email) => email._id === highlightedEmail);
                handleKeyboardNavigate(index >= 0 ? index : emails.length, -1);
                return;
            }
            if (key === 'escape') {
                if (hasSelection) {
                    event.preventDefault();
                    clearBulkSelection();
                }
                return;
            }
            if (key === 'enter' && highlightedEmail) {
                event.preventDefault();
                const email = emails.find((entry) => entry._id === highlightedEmail);
                if (!email) {
                    return;
                }
                if (activeTab === 'drafts' || email.type === 'drafts') {
                    openDraftEmail(email);
                    return;
                }
                const mailboxType = getEmailMailboxType(email) || activeTab || 'inbox';
                const queryString = searchParams.toString();
                navigate(`${routes.emails.path}/${mailboxType}/${email._id}${queryString ? `?${queryString}` : ''}`);
                return;
            }
            if (!hasSelection) {
                return;
            }
            if (key === 'e' && type !== 'bin') {
                event.preventDefault();
                archiveSelectedEmails();
            } else if (key === 'u') {
                event.preventDefault();
                markSelectedReadState(false);
            } else if (key === 's' && type !== 'bin' && !event.metaKey && !event.ctrlKey) {
                event.preventDefault();
                if (type === 'spam') {
                    restoreSelectedFromSpam();
                } else {
                    markSelectedAsSpam();
                }
            } else if (key === 'b') {
                event.preventDefault();
                requestDesktopNotifications().then((ok) => {
                    showActionToast(ok ? 'Desktop notifications on' : 'Notifications not allowed');
                });
            }
        };

        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    });

    const handleReadSummary = (email) => startReadSummary(email?._id, { subject: email?.subject });

    const openDraftEmail = async (email) => {
        // Ignore a second click while this draft is still loading.
        const draftLoadKey = String(email._id);
        if (draftLoadsInFlight.current.has(draftLoadKey)) {
            return;
        }
        draftLoadsInFlight.current.add(draftLoadKey);
        let result;
        try {
            result = await getEmailByIdService.call({}, email._id, { silent: true });
        } finally {
            draftLoadsInFlight.current.delete(draftLoadKey);
        }
        if (result.error || !result.data) {
            showActionToast(result.error || 'Could not load this draft', 'error');
            return;
        }

        const fullEmail = result.data;
        openComposeDraft({
            _id: fullEmail._id,
            to: fullEmail.to || '',
            cc: fullEmail.cc || '',
            bcc: fullEmail.bcc || '',
            subject: fullEmail.subject || '',
            body: fullEmail.body || htmlToPlainText(fullEmail.body_html || ''),
            body_html: fullEmail.body_html || '',
            in_reply_to: fullEmail.in_reply_to || '',
            references: Array.isArray(fullEmail.references) ? fullEmail.references : [],
            attachments: Array.isArray(fullEmail.attachments) ? fullEmail.attachments : [],
            show_cc: Boolean(fullEmail.cc),
            show_bcc: Boolean(fullEmail.bcc),
            title: fullEmail.subject ? `Draft: ${fullEmail.subject}` : 'Draft'
        });
    };

    const archiveSelectedEmails = async () => {
        if (!hasSelection) {
            return;
        }
        const countBeforeAction = selectionCount;
        const payload = getBulkPayload();
        const action = archiveToggleAction;
        const service = action.archived ? restoreArchivedEmailsService : archiveEmailsService;
        const previousPage = page;
        const idsToRemove = allMatchingSelected ? [] : [...selectedEmails];
        const cacheParams = { activeTab: listMailboxType, labelFilter, searchFilter, participantFilter, unreadFilter, sectionOnly: sectionOnlySearch, page };
        const previousEmails = emails;
        const previousTotal = totalEmails;

        if (allMatchingSelected) {
            const result = await service.call(payload);
            if (result.error) {
                showActionToast(result.error, 'error');
                return;
            }
            const ids = result.data?.ids;
            const count = Number(result.data?.count ?? countBeforeAction);
            clearBulkSelection();
            clearEmailListCache();
            setPage(1);
            fetchEmailList({ silent: true, pageOverride: 1 });
            requestMailboxCountsRefresh();
            if (ids?.length) {
                offerArchiveUndo({ count, ids, action, previousPage });
            } else {
                showActionToast(`${count} messages ${action.pastTense}`);
            }
            return;
        }

        const nextEmails = previousEmails.filter((row) => !emailMatchesRemoval(row, idsToRemove));
        const removedRows = previousEmails.length - nextEmails.length;
        setEmails(nextEmails);
        setTotalEmails(Math.max(0, previousTotal - removedRows));
        clearBulkSelection();
        removeEmailsFromListCache(idsToRemove);
        writeEmailListCache(cacheParams, nextEmails);

        const result = await service.call(payload);
        if (result.error) {
            setEmails(previousEmails);
            setTotalEmails(previousTotal);
            writeEmailListCache(cacheParams, previousEmails);
            showActionToast(result.error, 'error');
            return;
        }

        const count = Number(result.data?.count) || countBeforeAction;
        clearEmailListCache();
        fetchEmailList({ silent: true });
        requestMailboxCountsRefresh();
        offerArchiveUndo({
            count,
            ids: idsToRemove,
            action,
            previousEmails,
            previousTotal,
            previousPage,
            cacheParams
        });
    };

    const markSelectedReadState = async (read) => {
        if (!hasSelection) {
            return;
        }

        const countBeforeAction = selectionCount;
        const idsSnapshot = allMatchingSelected ? [] : [...selectedEmails];
        const payload = buildReadTogglePayload({
            selectedEmails: idsSnapshot,
            allMatchingSelected,
            scope: buildBulkScope(),
            value: read
        });
        const result = await toggleReadService.call(payload);
        if (result.error) {
            showActionToast(result.error, 'error');
            return;
        }

        const count = Number(result.data?.count) || countBeforeAction;
        if (!allMatchingSelected && idsSnapshot.length) {
            markEmailReadInCache(idsSnapshot, read);
            if (unreadFilter && read) {
                setEmails((current) => current.filter((email) => !emailMatchesRemoval(email, idsSnapshot)));
                setTotalEmails((current) => Math.max(0, current - count));
            } else {
                setEmails((current) => current.map((email) => (
                    emailMatchesRemoval(email, idsSnapshot)
                        ? { ...email, read }
                        : email
                )));
            }
        } else {
            clearEmailListCache();
            await fetchEmailList({ silent: true });
        }

        clearBulkSelection();
        requestMailboxCountsRefresh();
        showActionToast(
            `${count} message${count === 1 ? '' : 's'} marked as ${read ? 'read' : 'unread'}`
        );
    };

    const archiveToggleAction = getArchiveToggleAction(activeTab);
    const canArchiveRows = activeTab === 'archived' || activeTab === 'inbox' || activeTab === 'starred' || Boolean(labelFilter);

    const toggleArchivedEmail = async (email) => {
        if (!email?._id || !canArchiveRows) {
            return;
        }

        const ids = getEmailSelectionIds(email);
        const cacheParams = { activeTab: listMailboxType, labelFilter, searchFilter, participantFilter, unreadFilter, sectionOnly: sectionOnlySearch, page };
        const previousEmails = emails;
        const previousTotal = totalEmails;
        const nextEmails = previousEmails.filter((row) => !emailMatchesRemoval(row, ids));
        const removedRows = previousEmails.length - nextEmails.length;

        setEmails(nextEmails);
        setSelectedEmails((current) => current.filter((id) => !ids.includes(id)));
        setTotalEmails(Math.max(0, previousTotal - removedRows));
        removeEmailsFromListCache(ids);
        writeEmailListCache(cacheParams, nextEmails);

        const service = archiveToggleAction.archived ? restoreArchivedEmailsService : archiveEmailsService;
        const result = await service.call(ids, '', { silent: true });
        if (result.error) {
            setEmails(previousEmails);
            setTotalEmails(previousTotal);
            writeEmailListCache(cacheParams, previousEmails);
            showActionToast(result.error, 'error');
            return;
        }

        const count = Number(result.data?.count) || ids.length;
        clearEmailListCache();
        requestMailboxCountsRefresh();
        offerArchiveUndo({
            count,
            ids,
            action: archiveToggleAction,
            previousEmails,
            previousTotal,
            previousPage: page,
            cacheParams
        });
    };

    const markSelectedAsSpam = async () => {
        if (!hasSelection) {
            return;
        }

        if (allMatchingSelected) {
            const count = selectionCount;
            const result = await markSpamEmailsService.call(getBulkPayload());
            if (result.error) {
                showActionToast(result.error, 'error');
                return;
            }
            clearBulkSelection();
            clearEmailListCache();
            setEmails([]);
            setTotalEmails(0);
            setTotalPages(1);
            setPage(1);
            requestMailboxCountsRefresh();
            showActionToast(`${Number(result.data?.count) || count} messages marked as spam`);
            return;
        }

        const idsToRemove = [...selectedEmails];
        const cacheParams = { activeTab: listMailboxType, labelFilter, searchFilter, participantFilter, unreadFilter, sectionOnly: sectionOnlySearch, page };
        const previousEmails = emails;
        const previousTotal = totalEmails;
        const removedRows = previousEmails.filter((email) => emailMatchesRemoval(email, idsToRemove));
        const nextEmails = previousEmails.filter((email) => !emailMatchesRemoval(email, idsToRemove));

        setSelectedEmails([]);
        setEmails(nextEmails);
        setTotalEmails(Math.max(0, previousTotal - removedRows.length));
        removeEmailsFromListCache(idsToRemove);
        writeEmailListCache(cacheParams, nextEmails);

        const result = await markSpamEmailsService.call(idsToRemove);
        if (result.error) {
            setEmails(previousEmails);
            setTotalEmails(previousTotal);
            writeEmailListCache(cacheParams, previousEmails);
            showActionToast(result.error, 'error');
            return;
        }

        requestMailboxCountsRefresh();
        showActionToast(`${idsToRemove.length} message${idsToRemove.length === 1 ? '' : 's'} marked as spam`);
    };

    const restoreSelectedFromSpam = async () => {
        if (!hasSelection) {
            return;
        }

        if (allMatchingSelected) {
            const count = selectionCount;
            const result = await restoreSpamEmailsService.call(getBulkPayload());
            if (result.error) {
                showActionToast(result.error, 'error');
                return;
            }
            clearBulkSelection();
            clearEmailListCache();
            setEmails([]);
            setTotalEmails(0);
            setTotalPages(1);
            setPage(1);
            requestMailboxCountsRefresh();
            showActionToast(`${Number(result.data?.count) || count} messages restored from spam`);
            return;
        }

        const idsToRemove = [...selectedEmails];
        const cacheParams = { activeTab: listMailboxType, labelFilter, searchFilter, participantFilter, unreadFilter, sectionOnly: sectionOnlySearch, page };
        const previousEmails = emails;
        const previousTotal = totalEmails;
        const nextEmails = previousEmails.filter((email) => !emailMatchesRemoval(email, idsToRemove));

        setSelectedEmails([]);
        setEmails(nextEmails);
        setTotalEmails(Math.max(0, previousTotal - (previousEmails.length - nextEmails.length)));
        removeEmailsFromListCache(idsToRemove);
        writeEmailListCache(cacheParams, nextEmails);

        const result = await restoreSpamEmailsService.call(idsToRemove);
        if (result.error) {
            setEmails(previousEmails);
            setTotalEmails(previousTotal);
            writeEmailListCache(cacheParams, previousEmails);
            showActionToast(result.error, 'error');
            return;
        }

        requestMailboxCountsRefresh();
        showActionToast(`${idsToRemove.length} message${idsToRemove.length === 1 ? '' : 's'} restored from spam`);
    };

    const muteSelectedEmails = async (hours = 168) => {
        if (!hasSelection) {
            return;
        }
        const ids = allMatchingSelected ? null : [...selectedEmails];
        const payload = allMatchingSelected ? { ...getBulkPayload(), hours } : { ids, hours };
        const result = await muteEmailsService.call(payload);
        if (result.error) {
            showActionToast(result.error, 'error');
            return;
        }
        clearBulkSelection();
        requestMailboxCountsRefresh();
        showActionToast('Muted');
        fetchEmailList({ silent: true });
    };

    const snoozeSelectedEmails = async (hours = 24) => {
        if (!hasSelection) {
            return;
        }
        const ids = allMatchingSelected ? null : [...selectedEmails];
        const payload = allMatchingSelected ? { ...getBulkPayload(), hours } : { ids, hours };
        const result = await snoozeEmailsService.call(payload);
        if (result.error) {
            showActionToast(result.error, 'error');
            return;
        }
        clearBulkSelection();
        if (!allMatchingSelected) {
            removeEmailsFromListCache(ids);
            setEmails((current) => current.filter((email) => !emailMatchesRemoval(email, ids)));
        } else {
            clearEmailListCache();
            setEmails([]);
        }
        showActionToast('Snoozed');
    };

    const wakeSelectedEmails = async () => {
        if (!hasSelection) {
            return;
        }
        const ids = allMatchingSelected ? null : [...selectedEmails];
        const payload = allMatchingSelected ? getBulkPayload() : { ids };
        const result = await wakeSnoozedEmailsService.call(payload);
        if (result.error) {
            showActionToast(result.error, 'error');
            return;
        }
        clearBulkSelection();
        if (!allMatchingSelected) {
            removeEmailsFromListCache(ids);
            setEmails((current) => current.filter((email) => !emailMatchesRemoval(email, ids)));
        } else {
            clearEmailListCache();
            setEmails([]);
        }
        requestMailboxCountsRefresh();
        showActionToast('Woken');
    };

    const moveSelectedToLabel = (_labelSlug, _ids, error) => {
        if (error) {
            showActionToast(error, 'error');
            return;
        }

        clearBulkSelection();
        clearEmailListCache();
        fetchEmailList({ silent: true });
    };

    const confirmMoveToLabel = (labelSlug, ids, affectedCount) => {
        const labelName = getLabelDisplayName(labelSlug, labelNameMap);
        const count = Number(affectedCount ?? ids.length);
        const message = count === 1
            ? `Moved to ${labelName}`
            : `${count} messages moved to ${labelName}`;
        showActionToast(message);
    };

    const deleteSelectedEmails = () => {
        const idsForDelete = getDeleteSelectionIds({ deleteTargetIds, selectedEmails, allMatchingSelected });

        if (!idsForDelete.length && !allMatchingSelected) {
            return;
        }

        if (allMatchingSelected && !deleteTargetIds.length) {
            const count = selectionCount;
            const payload = getBulkPayload();
            setConfirmDeleteOpen(false);
            setDeleteTargetIds([]);
            clearBulkSelection();
            clearEmailListCache();
            setEmails([]);
            setHighlightedEmail('');
            setTotalEmails(0);
            setTotalPages(1);
            setPage(1);

            const apiCall = isPermanentDelete
                ? deleteEmailsService.call(payload)
                : moveEmailsToBin.call(payload);

            apiCall.then((result) => {
                if (result.error) {
                    showActionToast(result.error, 'error');
                    setStarredEmail((prevState) => !prevState);
                    return;
                }

                const affectedCount = Number(result.data?.count ?? count);
                requestMailboxCountsRefresh();
                if (isPermanentDelete) {
                    showActionToast(`${affectedCount} message${affectedCount === 1 ? '' : 's'} deleted permanently`);
                    return;
                }

                const ids = result.data?.ids;
                if (ids?.length) {
                    offerBinUndo({ count: affectedCount, ids, refreshOnUndo: true, previousPage: 1 });
                } else {
                    showActionToast(`${affectedCount} messages moved to Bin`);
                }
            });
            return;
        }

        const idsToRemove = [...idsForDelete];
        const cacheParams = { activeTab: listMailboxType, labelFilter, searchFilter, participantFilter, unreadFilter, sectionOnly: sectionOnlySearch, page };
        const previousEmails = emails;
        const previousTotal = totalEmails;
        const previousPage = page;
        const removedRows = previousEmails.filter((email) => emailMatchesRemoval(email, idsToRemove));
        const nextEmails = previousEmails.filter((email) => !emailMatchesRemoval(email, idsToRemove));
        const firstRemovedIndex = previousEmails.findIndex((email) => emailMatchesRemoval(email, idsToRemove));
        const nextFocusEmail = firstRemovedIndex >= 0
            ? nextEmails[Math.min(firstRemovedIndex, Math.max(0, nextEmails.length - 1))]
            : null;
        const nextTotal = Math.max(0, previousTotal - removedRows.length);
        const nextTotalPages = Math.max(1, Math.ceil(nextTotal / PAGE_SIZE));
        const nextPage = Math.min(page, nextTotalPages);
        const nextCacheParams = { activeTab: listMailboxType, labelFilter, searchFilter, participantFilter, unreadFilter, sectionOnly: sectionOnlySearch, page: nextPage };

        setConfirmDeleteOpen(false);
        setDeleteTargetIds([]);
        clearBulkSelection();
        setEmails(nextEmails);
        if (nextPage === page && nextFocusEmail?._id) {
            pendingFocusEmailId.current = nextFocusEmail._id;
        } else if (nextPage < page) {
            pendingFocusPosition.current = 'last';
        } else {
            setHighlightedEmail('');
        }
        setTotalEmails(nextTotal);
        setTotalPages(nextTotalPages);
        if (nextPage !== page) {
            setPage(nextPage);
        }
        removeEmailsFromListCache(idsToRemove);
        writeEmailListCache(nextCacheParams, nextEmails);

        const apiCall = isPermanentDelete
            ? deleteEmailsService.call(idsToRemove)
            : moveEmailsToBin.call(idsToRemove);

        apiCall.then((result) => {
            if (result.error) {
                setEmails(previousEmails);
                setTotalEmails(previousTotal);
                setTotalPages(Math.max(1, Math.ceil(previousTotal / PAGE_SIZE)));
                setPage(page);
                setDeleteTargetIds(idsToRemove);
                writeEmailListCache(cacheParams, previousEmails);
                showActionToast(result.error, 'error');
                return;
            }

            const count = idsToRemove.length;
            requestMailboxCountsRefresh();
            if (isPermanentDelete) {
                showActionToast(`${count} message${count === 1 ? '' : 's'} deleted permanently`);
                return;
            }

            offerBinUndo({
                count,
                ids: idsToRemove,
                restoredEmails: removedRows,
                previousEmails,
                previousTotal,
                previousPage,
                cacheParams
            });
        });
    };

    return (
        <div className="flex h-full min-h-0 flex-col bg-white dark:bg-slate-900">
            {isSyncing && emails.length > 0 && (
                <div className="h-0.5 w-full overflow-hidden bg-slate-100 dark:bg-slate-800">
                    <div className="h-full w-1/3 animate-pulse bg-blue-500" />
                </div>
            )}

            <div className="sticky top-0 z-10 border-b border-slate-200 dark:border-slate-700 bg-gradient-to-r from-slate-50 dark:from-slate-950 via-white dark:via-slate-900 to-blue-50/70 dark:to-blue-950/70 px-3 py-2.5 shadow-sm backdrop-blur sm:px-4">
                <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center justify-center gap-2 sm:justify-start">
                        <input
                            type="checkbox"
                            checked={allSelected}
                            aria-label="Select all messages"
                            ref={(input) => {
                                if (input) {
                                    input.indeterminate = someSelected;
                                }
                            }}
                            onChange={selectAllEmails}
                            className="h-4 w-4 rounded border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-300 focus:ring-blue-500"
                        />
                        <span className="inline-flex max-w-full items-center rounded-full border border-blue-100 dark:border-blue-800 bg-white dark:bg-slate-900 px-3 py-1 text-sm font-semibold text-blue-800 dark:text-blue-200 shadow-sm">
                            <span className="truncate">{listTitle}</span>
                        </span>
                        <IconButton
                            label="Refresh"
                            onClick={refreshMailbox}
                            disabled={isRefreshing}
                            className="!rounded-full !border-0 !bg-transparent !shadow-none hover:!bg-slate-100 dark:bg-slate-800 disabled:!opacity-100"
                        >
                            <MailshotIcon name="refresh" size={24} active={isRefreshing} />
                        </IconButton>
                        {hasSelection && type !== 'bin' && (
                            <IconButton label={archiveToggleAction.label} onClick={archiveSelectedEmails}>
                                <MailshotIcon name={archiveToggleAction.archived ? 'unarchive' : 'archive'} size={22} />
                            </IconButton>
                        )}
                        {hasSelection && (
                            <IconButton label="Mark as read" onClick={() => markSelectedReadState(true)}>
                                <MailshotIcon name="read" size={22} />
                            </IconButton>
                        )}
                        {hasSelection && (
                            <IconButton label="Mark as unread" onClick={() => markSelectedReadState(false)}>
                                <MailshotIcon name="unread" size={22} />
                            </IconButton>
                        )}
                        {hasSelection && type !== 'bin' && type !== 'spam' && (
                            <IconButton label="Mark as spam" onClick={markSelectedAsSpam}>
                                <MailshotIcon name="spam" size={22} />
                            </IconButton>
                        )}
                        {hasSelection && type === 'spam' && (
                            <IconButton label="Not spam" onClick={restoreSelectedFromSpam}>
                                <MailshotIcon name="undo" size={22} />
                            </IconButton>
                        )}
                        {hasSelection && type !== 'bin' && type !== 'spam' && type !== 'snoozed' && (
                            <IconButton label="Snooze 1 day" onClick={() => snoozeSelectedEmails(24)}>
                                <MailshotIcon name="snooze" size={22} />
                            </IconButton>
                        )}
                        {hasSelection && type === 'snoozed' && (
                            <IconButton label="Wake now" onClick={wakeSelectedEmails}>
                                <MailshotIcon name="wake" size={22} />
                            </IconButton>
                        )}
                        {hasSelection && type !== 'bin' && type !== 'spam' && (
                            <IconButton label="Mute 7 days" onClick={() => muteSelectedEmails(168)}>
                                <MailshotIcon name="mute" size={22} />
                            </IconButton>
                        )}
                        {type !== 'spam' && availableLabels.length > 0 && (
                            <MoveToLabelMenu
                                emailIds={selectedEmails}
                                selectionPayload={allMatchingSelected ? { scope: buildBulkScope() } : null}
                                selectionCount={selectionCount}
                                labels={availableLabels}
                                onMoved={moveSelectedToLabel}
                                onMoveConfirmed={confirmMoveToLabel}
                            />
                        )}
                        {hasSelection && (
                            <IconButton label="Delete" onClick={requestDeleteSelectedEmails}>
                                <MailshotIcon name="delete" size={22} />
                            </IconButton>
                        )}
                        {canSelectAllMatching && (
                            <div className="inline-flex max-w-full items-center gap-2 rounded-full border border-blue-100 dark:border-blue-800 bg-blue-50 dark:bg-blue-950 px-3 py-1 text-xs text-blue-800 dark:text-blue-200">
                                <span>
                                    All {emails.length} on this page selected.
                                </span>
                                <button
                                    type="button"
                                    onClick={() => setAllMatchingSelected(true)}
                                    className="font-semibold underline-offset-2 hover:underline"
                                >
                                    Select all {totalEmails} in {selectionScopeLabel}
                                </button>
                            </div>
                        )}
                        {allMatchingSelected && (
                            <div className="inline-flex max-w-full items-center gap-2 rounded-full border border-blue-200 dark:border-blue-800 bg-blue-600 px-3 py-1 text-xs font-medium text-white shadow-sm">
                                <span>All {totalEmails} in {selectionScopeLabel} selected.</span>
                                <button
                                    type="button"
                                    onClick={clearBulkSelection}
                                    className="font-semibold underline-offset-2 hover:underline"
                                >
                                    Clear
                                </button>
                            </div>
                        )}
                        <div className="min-w-0 text-center text-xs empty:hidden sm:flex-1 sm:text-left">
                            {isSyncing && emails.length > 0 && (
                                <span className="text-slate-500 dark:text-slate-400">Checking for new mail…</span>
                            )}
                            {!isSyncing && syncNotice && (
                                <span className="font-medium text-emerald-600 dark:text-emerald-300">{syncNotice}</span>
                            )}
                            {!isSyncing && !syncNotice && syncError && (
                                <span className="text-red-600 dark:text-red-300">{syncError}</span>
                            )}
                        </div>
                    </div>

                    <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:flex-row lg:w-auto lg:justify-end">
                        {readSummaryEnabled && isSuperuser && activeTab === 'inbox' && (
                            <button
                                type="button"
                                onClick={handleSummarizeAll}
                                disabled={summarizeAllActive || startSummarizeAllService.isLoading}
                                className={`inline-flex h-11 min-w-0 items-center justify-center rounded-full border px-3 text-center text-sm font-semibold transition disabled:cursor-wait disabled:opacity-70 sm:h-9 sm:shrink-0 ${
                                    summarizeAllActive
                                        ? 'border-emerald-600 bg-emerald-600 text-white shadow-sm'
                                        : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-emerald-200 dark:hover:border-emerald-800 hover:text-emerald-700 dark:hover:text-emerald-300'
                                }`}
                            >
                                {summarizeAllActive
                                    ? `Summarizing ${summarizeProgress.processed}/${summarizeProgress.total}`
                                    : 'Summarize all'}
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={toggleUnreadFilter}
                            aria-pressed={unreadFilter}
                            className={`inline-flex h-11 min-w-0 items-center justify-center rounded-full border px-3 text-center text-sm font-semibold transition sm:h-9 sm:shrink-0 ${
                                unreadFilter
                                    ? 'border-blue-600 bg-blue-600 text-white shadow-sm'
                                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-blue-200 dark:hover:border-blue-800 hover:text-blue-700 dark:hover:text-blue-300'
                            }`}
                        >
                            Unread only
                        </button>
                        <label className={`inline-flex h-11 min-w-0 cursor-pointer items-center justify-center gap-2 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-center text-sm font-semibold text-slate-700 dark:text-slate-200 shadow-sm transition hover:border-blue-200 dark:hover:border-blue-800 hover:text-blue-700 dark:hover:text-blue-300 sm:col-auto sm:h-9 sm:shrink-0 ${readSummaryEnabled && isSuperuser && activeTab === 'inbox' ? 'col-span-2' : ''}`}>
                            <input
                                type="checkbox"
                                checked={sectionOnlySearch}
                                onChange={toggleSectionOnlySearch}
                                className="h-4 w-4 rounded border-slate-300 dark:border-slate-600 text-blue-600 dark:text-blue-300 focus:ring-blue-500"
                            />
                            {getSectionOnlySearchLabel(activeTab, tabTitles)}
                        </label>
                        <form
                            onSubmit={submitSearch}
                            className="col-span-2 flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 shadow-sm transition focus-within:border-blue-300 focus-within:ring-2 focus-within:ring-blue-100 sm:col-auto sm:min-h-10 sm:min-w-[18rem] lg:w-80"
                        >
                            <MailshotIcon name="search" size={20} />
                            <input
                                type="search"
                                value={searchInput}
                                onChange={(event) => setSearchInput(event.target.value)}
                                placeholder={sectionOnlySearch
                                    ? `Search ${tabTitles[activeTab] || 'section'} (from: is:unread has:attachment)`
                                    : 'Search all mail (from: to: subject: is:unread has:attachment)'}
                                className="min-w-0 flex-1 bg-transparent py-0.5 text-sm text-slate-800 dark:text-slate-100 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500 placeholder:text-slate-400"
                            />
                            {searchFilter && (
                                <button
                                    type="button"
                                    onClick={clearSearch}
                                    aria-label="Clear search"
                                    className="rounded-full p-1 text-slate-400 transition hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-600 dark:hover:text-slate-300"
                                >
                                    <MailshotIcon name="close" size={18} />
                                </button>
                            )}
                        </form>
                    </div>
                </div>
            </div>

            <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
                {showBlockingLoader && (
                    <div className="flex items-center justify-center gap-3 py-16">
                        <Spinner size={28} />
                        <span className="text-sm text-slate-500 dark:text-slate-400">Loading messages…</span>
                    </div>
                )}

                {emails.length > 0 && (
                    <div className={isFetching && !isSyncing ? 'opacity-90 transition-opacity' : ''}>
                        {emails.map((email, index) => (
                            <Email
                                email={email}
                                index={index}
                                key={email._id || email.messageId}
                                setStarredEmail={setStarredEmail}
                                onToggleStar={handleToggleStar}
                                checkedEmails={allMatchingSelected ? pageSelectionIds : selectedEmails}
                                highlightedEmail={highlightedEmail}
                                labelNameMap={labelNameMap}
                                senderColumnWidthCh={senderColumnWidthCh}
                                rowTone={index % 2 === 1 ? 'muted' : 'plain'}
                                readSummaryEnabled={readSummaryEnabled}
                                readSummaryLoading={readSummaryPendingEmailIds.has(email._id)}
                                onReadSummary={handleReadSummary}
                                onReadSummaryContextMenu={(event) => openReadSummaryMenu(event, email._id, email.subject)}
                                onRowSelect={handleRowSelect}
                                onCheckboxSelect={handleCheckboxSelect}
                                onKeyboardDelete={handleKeyboardDelete}
                                onKeyboardNavigate={handleKeyboardNavigate}
                                onOpenDraft={openDraftEmail}
                                onArchiveToggle={canArchiveRows ? toggleArchivedEmail : null}
                                archiveActionLabel={archiveToggleAction.label}
                                isArchiveView={archiveToggleAction.archived}
                                deleteDialogOpen={confirmDeleteOpen}
                            />
                        ))}
                    </div>
                )}

                {!showBlockingLoader && loadError && emails.length === 0 && (
                    <NoMails message={{ heading: 'Could not load messages', subHeading: loadError }} />
                )}

                {!showBlockingLoader && !loadError && emails.length === 0 && (
                    <NoMails message={buildEmptyMessage({ searchFilter, participantFilter, labelFilter, listTitle, activeTab })} />
                )}
            </div>

            {totalPages > 1 && (
                <div className="grid items-center gap-3 border-t border-slate-100 dark:border-slate-800 px-4 py-3 text-sm text-slate-600 dark:text-slate-300 sm:grid-cols-[1fr_auto_1fr]">
                    <span className="text-center sm:text-left">
                        {totalEmails} messages
                    </span>
                    <div className="flex items-center justify-center gap-2">
                        <Button
                            variant="secondary"
                            size="sm"
                            disabled={page <= 1}
                            onClick={() => setPage((value) => Math.max(1, value - 1))}
                        >
                            Previous
                        </Button>
                        <label className="flex items-center gap-2 whitespace-nowrap">
                            <span>Page</span>
                            <select
                                value={page}
                                onChange={(event) => setPage(Number(event.target.value))}
                                className="h-8 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 text-sm text-slate-800 dark:text-slate-100 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100 dark:focus:ring-blue-900"
                            >
                                {Array.from({ length: totalPages }, (_, index) => index + 1).map((pageNumber) => (
                                    <option key={pageNumber} value={pageNumber}>
                                        {pageNumber}
                                    </option>
                                ))}
                            </select>
                            <span>of {totalPages}</span>
                        </label>
                        <Button
                            variant="secondary"
                            size="sm"
                            disabled={page >= totalPages}
                            onClick={() => setPage((value) => Math.min(totalPages, value + 1))}
                        >
                            Next
                        </Button>
                    </div>
                    <span className="hidden text-right sm:block">
                        Page {page} of {totalPages}
                    </span>
                </div>
            )}

            {(searchFilter || participantFilter) && (
                <div className="border-t border-slate-100 dark:border-slate-800 px-4 py-2">
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => updateListSearchParams(searchFilter ? { search: '' } : { participant: '' })}
                    >
                        {searchFilter ? 'Clear search' : 'Clear filter'}
                    </Button>
                </div>
            )}

            <ConfirmDialog
                open={confirmDeleteOpen}
                title={isPermanentDelete ? 'Delete forever?' : 'Move to Bin?'}
                message={isPermanentDelete
                    ? `Permanently delete ${(deleteTargetIds.length || selectionCount)} selected message${(deleteTargetIds.length || selectionCount) === 1 ? '' : 's'}? This cannot be undone.`
                    : `Move ${(deleteTargetIds.length || selectionCount)} selected message${(deleteTargetIds.length || selectionCount) === 1 ? '' : 's'} to Bin?`}
                confirmLabel={isPermanentDelete ? 'Delete forever' : 'Move to Bin'}
                onConfirm={deleteSelectedEmails}
                onCancel={() => {
                    setConfirmDeleteOpen(false);
                    setDeleteTargetIds([]);
                }}
            />

            <Toast
                open={snackbar.open}
                message={snackbar.message}
                severity={snackbar.severity}
                onClose={() => setSnackbar({ ...snackbar, open: false })}
            />
        </div>
    );
};

export default Emails;
