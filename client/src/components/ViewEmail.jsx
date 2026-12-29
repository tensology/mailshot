import AttachmentPreview from './common/AttachmentPreview';
import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import useApi from '../hooks/useApi';
import { API_URLS } from '../services/api.urls';
import {
    clearEmailListCache,
    markEmailReadInCache,
    requestMailboxCountsRefresh,
    removeEmailsFromListCache,
    setActionNotice,
    emitEmailsRestored
} from '../utils/emailListCache';
import { getCachedThread, setCachedThread } from '../utils/threadCache';
import {
    buildForwardBody,
    buildForwardHtml,
    buildReplyAllRecipients,
    buildReplyBody,
    buildReplyHtml,
    buildReplyRecipients
} from '../utils/recipients';
import { useCompose } from '../context/ComposeContext';
import { useAuth } from '../context/AuthContext';
import ConfirmDialog from './common/ConfirmDialog';
import MoveToLabelMenu from './MoveToLabelMenu';
import ThreadMessage from './ThreadMessage';
import Button from './ui/Button';
import IconButton from './ui/IconButton';
import MailshotFileIcon from './ui/MailshotFileIcon';
import MailshotIcon from './ui/MailshotIcon';
import Spinner from './ui/Spinner';
import Toast from './ui/Toast';
import { getLabelDisplayName } from '../utils/labels';
import { useLabels } from '../context/LabelsContext';
import { useReadSummary } from '../context/ReadSummaryContext';
import { useUndoDelete } from '../context/UndoDeleteContext';
import { isDeleteKeyboardShortcut, getThreadSelectionIds } from '../utils/mailActions';
import { getVisibleAttachments } from '../utils/attachments';
import { getEmbeddableLinks } from '../utils/linkPreviews';
import {
    downloadAttachment,
    getAttachmentPreviewKind,
    loadAttachmentPreview
} from '../utils/downloadAttachment';

const ViewEmail = () => {
    const { username } = useAuth();
    const { openComposeDraft } = useCompose();
    const getThreadService = useApi(API_URLS.getEmailThread);
    const { labels, labelNameMap } = useLabels();
    const removeLabelService = useApi(API_URLS.moveEmailsToLabel);
    const toggleReadService = useApi(API_URLS.toggleReadMail);
    const archiveEmailsService = useApi(API_URLS.archiveEmails);
    const restoreArchivedEmailsService = useApi(API_URLS.restoreArchivedEmails);
    const markSpamEmailsService = useApi(API_URLS.markSpamEmails);
    const restoreSpamEmailsService = useApi(API_URLS.restoreSpamEmails);
    const muteEmailsService = useApi(API_URLS.muteEmails);
    const snoozeEmailsService = useApi(API_URLS.snoozeEmails);
    const wakeSnoozedEmailsService = useApi(API_URLS.wakeSnoozedEmails);
    const moveEmailsToBin = useApi(API_URLS.moveEmailsToBin);
    const deleteEmailsService = useApi(API_URLS.deleteEmails);
    const restoreEmailsFromBin = useApi(API_URLS.restoreEmailsFromBin);
    const downloadAttachmentService = useApi(API_URLS.downloadAttachment);
    const { showUndoDelete } = useUndoDelete();
    const {
        enabled: readSummaryEnabled,
        pendingEmailIds: readSummaryPendingEmailIds,
        startReadSummary,
        openReadSummaryMenu
    } = useReadSummary();
    const { type, id } = useParams();
    const navigate = useNavigate();
    const location = useLocation();
    const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
    const [thread, setThread] = useState(() => getCachedThread(id) || []);
    const [snackbar, setSnackbar] = useState({ open: false, message: '', severity: 'success' });
    const [loadError, setLoadError] = useState('');
    const [previewItem, setPreviewItem] = useState(null);
    const labelFilter = new URLSearchParams(location.search).get('label');
    const backUrl = `/emails/${labelFilter ? 'allmail' : type || 'inbox'}${location.search || ''}`;
    const toolbarButtonClass = 'border-0 bg-transparent shadow-none hover:bg-transparent hover:shadow-none';

    useEffect(() => () => {
        if (previewItem?.objectUrl) {
            URL.revokeObjectURL(previewItem.objectUrl);
        }
    }, [previewItem]);

    useEffect(() => {
        if (!id) {
            return;
        }

        markEmailReadInCache(id);
        setThread((current) => current.map((message) => ({ ...message, read: true })));
        toggleReadService.call({ id, value: true }, '', { silent: true }).then(() => {
            requestMailboxCountsRefresh();
        });
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id]);

    useEffect(() => {
        let cancelled = false;
        const loadThread = async () => {
            if (!id) {
                return;
            }

            const cached = getCachedThread(id);
            if (cached?.length) {
                setThread(cached.map((message) => ({ ...message, read: true })));
                markEmailReadInCache([id, ...cached.map((message) => message._id)]);
            }

            setLoadError('');
            const result = await getThreadService.call({}, `${id}/thread`, { silent: Boolean(cached?.length) });
            if (cancelled) {
                return;
            }
            if (result.error) {
                if (!cached?.length) {
                    setLoadError(result.error);
                    setThread([]);
                }
                return;
            }

            const messages = Array.isArray(result.data) ? result.data : [];
            const readMessages = messages.map((message) => ({ ...message, read: true }));
            setThread(readMessages);
            setCachedThread(id, readMessages);
            markEmailReadInCache([id, ...readMessages.map((message) => message._id)]);
        };

        loadThread();
        return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id]);

    const sortedThread = [...thread].sort((left, right) => new Date(right.date) - new Date(left.date));
    const latestEmailId = sortedThread[0]?._id || '';
    const primaryEmail = sortedThread[0] || thread.find((message) => message._id === id) || null;

    const emailLabels = primaryEmail?.labels || [];
    const appliedLabels = new Map();
    for (const label of labels) {
        const count = thread.filter((message) => message.labels?.includes(label.slug)).length;
        appliedLabels.set(label.slug, count > 0 && (count === thread.length ? true : 'mixed'));
    }

    useEffect(() => {
        if (!primaryEmail || confirmDeleteOpen) {
            return undefined;
        }

        const onKeyDown = (event) => {
            const target = event.target;
            const isEditable = target && (
                target.tagName === 'INPUT'
                || target.tagName === 'TEXTAREA'
                || target.tagName === 'SELECT'
                || target.isContentEditable
            );
            if (isEditable || event.metaKey || event.ctrlKey || event.altKey) {
                return;
            }

            if (isDeleteKeyboardShortcut(event)) {
                event.preventDefault();
                setConfirmDeleteOpen(true);
                return;
            }

            const key = String(event.key || '').toLowerCase();
            if (key === 'escape') {
                event.preventDefault();
                navigate(backUrl);
            } else if (key === 'e' && !['bin', 'spam', 'sent', 'drafts'].includes(type || '')) {
                event.preventDefault();
                toggleArchive();
            } else if (key === 'r') {
                event.preventDefault();
                openReplyDraft(primaryEmail, 'reply');
            } else if (key === 'a') {
                event.preventDefault();
                openReplyDraft(primaryEmail, 'reply-all');
            } else if (key === 'f') {
                event.preventDefault();
                openReplyDraft(primaryEmail, 'forward');
            }
        };

        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [confirmDeleteOpen, primaryEmail, backUrl, type]);

    if (getThreadService.isLoading && thread.length === 0) {
        return (
            <div className="flex items-center justify-center gap-3 py-16">
                <Spinner size={28} />
                <span className="text-sm text-slate-500 dark:text-slate-400">Loading message…</span>
            </div>
        );
    }

    if (!primaryEmail || loadError) {
        return (
            <div className="px-4 py-8 sm:px-6">
                <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Could not load this message.</h1>
                {loadError && <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{loadError}</p>}
                <Button className="mt-4" onClick={() => navigate(backUrl)}>
                    Back to inbox
                </Button>
            </div>
        );
    }

    const subject = primaryEmail?.subject || '(no subject)';
    const isArchivedView = type === 'archived';
    const isSpamView = type === 'spam';
    const isSnoozedView = type === 'snoozed';
    const canToggleArchive = !['bin', 'spam', 'sent', 'drafts'].includes(type || '');
    const canToggleSpam = !['bin', 'sent', 'drafts'].includes(type || '');
    const canSnoozeOrMute = canToggleSpam && !isSnoozedView;
    const archiveActionLabel = isArchivedView ? 'Unarchive' : 'Archive';
    const spamActionLabel = isSpamView ? 'Not spam' : 'Mark as spam';
    const archiveIconName = isArchivedView ? 'unarchive' : 'archive';
    const downloadMessageAttachment = async (path, filename) => {
        const result = await downloadAttachment({
            call: downloadAttachmentService.call,
            path,
            filename
        });
        if (result.error) {
            setSnackbar({ open: true, message: result.error, severity: 'error' });
        }
    };

    const openReplyDraft = (message, mode) => {
        const plainBody = message.body || '';
        const replySubject = (message.subject || '').startsWith('Re:')
            ? message.subject
            : `Re: ${message.subject || '(no subject)'}`;
        const references = [...(message.references || []), message.messageId].filter(Boolean);

        if (mode === 'forward') {
            const forwardedAttachments = getVisibleAttachments(message).map((attachment) => ({
                source: 'forwarded',
                emailId: String(message._id || ''),
                attachmentId: String(attachment.attachment_id || ''),
                name: attachment.filename || 'attachment',
                filename: attachment.filename || 'attachment',
                size: Number(attachment.size || 0),
                type: attachment.content_type || 'application/octet-stream',
                content_type: attachment.content_type || 'application/octet-stream',
                url: ''
            })).filter((attachment) => attachment.emailId && attachment.attachmentId);

            openComposeDraft({
                to: '',
                subject: (message.subject || '').startsWith('Fwd:') ? message.subject : `Fwd: ${message.subject || '(no subject)'}`,
                body: buildForwardBody(message, plainBody),
                body_html: buildForwardHtml(message, plainBody),
                forwarded_attachments: forwardedAttachments,
                title: 'Forward'
            });
            return;
        }

        if (mode === 'reply-all') {
            const { to, cc } = buildReplyAllRecipients(message, username);
            openComposeDraft({
                to,
                cc,
                show_cc: Boolean(cc),
                subject: replySubject,
                body: buildReplyBody(message, plainBody),
                body_html: buildReplyHtml(message, plainBody),
                in_reply_to: message.messageId || '',
                references,
                title: 'Reply all'
            });
            return;
        }

        openComposeDraft({
            to: buildReplyRecipients(message).join(', '),
            subject: replySubject,
            body: buildReplyBody(message, plainBody),
            body_html: buildReplyHtml(message, plainBody),
            in_reply_to: message.messageId || '',
            references,
            title: 'Reply'
        });
    };

    const removeLabel = async (label, ids) => {
        if (removeLabelService.isLoading) return;
        const result = await removeLabelService.call({ ids, label, remove: true });
        if (result.error) {
            setSnackbar({ open: true, message: result.error, severity: 'error' });
            return;
        }

        setThread((current) => current.map((message) => ids.includes(message._id)
            ? { ...message, labels: (message.labels || []).filter((slug) => slug !== label) }
            : message));
        clearEmailListCache();
        requestMailboxCountsRefresh();
        setSnackbar({ open: true, message: `Removed ${getLabelDisplayName(label, labelNameMap)}`, severity: 'success' });
    };

    const getCurrentEmailSelectionIds = () => getThreadSelectionIds({
        thread,
        primaryEmail,
        fallbackId: id
    });

    const moveToLabel = (labelSlug, ids, error) => {
        if (error) {
            setSnackbar({ open: true, message: error, severity: 'error' });
            return;
        }

        setThread((current) => current.map((message) => {
            const currentLabels = message.labels || [];
            return ids.includes(message._id) && !currentLabels.includes(labelSlug)
                ? { ...message, labels: [...currentLabels, labelSlug] }
                : message;
        }));
        clearEmailListCache();

        if (!labelFilter && (type === 'inbox' || type === 'bin')) {
            navigate(backUrl);
        }
    };

    const confirmMoveToLabel = (labelSlug) => {
        const message = `Moved to ${getLabelDisplayName(labelSlug, labelNameMap)}`;

        if (!labelFilter && (type === 'inbox' || type === 'bin')) {
            setActionNotice(message);
            return;
        }

        setSnackbar({ open: true, message, severity: 'success' });
    };

    const deleteEmail = async () => {
        const idsToDelete = getCurrentEmailSelectionIds();
        const isPermanentDelete = type === 'bin';
        const restoredEmails = thread.length ? [...thread] : [{ ...primaryEmail }];

        setConfirmDeleteOpen(false);

        const apiCall = isPermanentDelete
            ? deleteEmailsService.call(idsToDelete)
            : moveEmailsToBin.call(idsToDelete);

        const result = await apiCall;
        if (result.error) {
            setSnackbar({ open: true, message: result.error, severity: 'error' });
            return;
        }

        removeEmailsFromListCache(idsToDelete);
        requestMailboxCountsRefresh();

        if (isPermanentDelete) {
            setActionNotice('Message deleted permanently');
            navigate(backUrl);
            return;
        }

        showUndoDelete({
            message: 'Message moved to Bin',
            restore: async () => {
                const restoreResult = await restoreEmailsFromBin.call(idsToDelete);
                if (restoreResult.error) {
                    setSnackbar({ open: true, message: restoreResult.error, severity: 'error' });
                    throw new Error(restoreResult.error);
                }

                emitEmailsRestored(restoredEmails, idsToDelete);
                requestMailboxCountsRefresh();
                setSnackbar({ open: true, message: 'Message restored', severity: 'success' });
            }
        });

        navigate(backUrl);
    };

    const toggleArchive = async () => {
        const ids = getCurrentEmailSelectionIds();
        const service = isArchivedView ? restoreArchivedEmailsService : archiveEmailsService;
        const result = await service.call(ids);
        if (result.error) {
            setSnackbar({ open: true, message: result.error, severity: 'error' });
            return;
        }

        removeEmailsFromListCache(ids);
        requestMailboxCountsRefresh();
        setActionNotice(`Message ${isArchivedView ? 'unarchived' : 'archived'}`);
        navigate(backUrl);
    };

    const toggleSpam = async () => {
        const ids = getCurrentEmailSelectionIds();
        const service = isSpamView ? restoreSpamEmailsService : markSpamEmailsService;
        const result = await service.call(ids);
        if (result.error) {
            setSnackbar({ open: true, message: result.error, severity: 'error' });
            return;
        }

        removeEmailsFromListCache(ids);
        requestMailboxCountsRefresh();
        setActionNotice(isSpamView ? 'Message restored from spam' : 'Message marked as spam');
        navigate(backUrl);
    };

    const snoozeCurrent = async () => {
        const ids = getCurrentEmailSelectionIds();
        const result = await snoozeEmailsService.call({ ids, hours: 24 });
        if (result.error) {
            setSnackbar({ open: true, message: result.error, severity: 'error' });
            return;
        }
        removeEmailsFromListCache(ids);
        setActionNotice('Snoozed for 1 day');
        navigate(backUrl);
    };

    const wakeCurrent = async () => {
        const ids = getCurrentEmailSelectionIds();
        const result = await wakeSnoozedEmailsService.call({ ids });
        if (result.error) {
            setSnackbar({ open: true, message: result.error, severity: 'error' });
            return;
        }
        removeEmailsFromListCache(ids);
        setActionNotice('Woken');
        navigate(backUrl);
    };

    const muteCurrent = async () => {
        const ids = getCurrentEmailSelectionIds();
        const result = await muteEmailsService.call({ ids, hours: 168 });
        if (result.error) {
            setSnackbar({ open: true, message: result.error, severity: 'error' });
            return;
        }
        requestMailboxCountsRefresh();
        setActionNotice('Muted for 7 days');
        navigate(backUrl);
    };

    const markAsUnread = async () => {
        const ids = getCurrentEmailSelectionIds();
        const result = await toggleReadService.call({ ids, value: false });
        if (result.error) {
            setSnackbar({ open: true, message: result.error, severity: 'error' });
            return;
        }

        markEmailReadInCache(ids, false);
        requestMailboxCountsRefresh();
        setActionNotice('Marked as unread');
        navigate(backUrl);
    };

    const openPrimaryReplyDraft = (mode) => {
        if (!primaryEmail) {
            return;
        }

        openReplyDraft(primaryEmail, mode);
    };

    const startCurrentReadSummary = () => startReadSummary(primaryEmail?._id, { subject: primaryEmail?.subject });

    const readSummaryLoading = readSummaryPendingEmailIds.has(primaryEmail._id);
    const readAloudReady = primaryEmail.read_aloud_status === 'ready';
    const renderMessageAttachments = (message, { inDraft = false } = {}) => {
        const messageAttachments = getVisibleAttachments(message);
        if (!messageAttachments.length) {
            return null;
        }

        return (
            <footer className={inDraft
                ? 'mt-4 w-full border-t border-green-200 dark:border-green-800 pt-4'
                : 'mx-auto mt-3 w-full border-t border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-950/80 px-3 py-4 sm:rounded-md sm:border'}
            >
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <h2 className={`text-sm font-semibold ${inDraft ? 'text-green-950 dark:text-green-100' : 'text-slate-900 dark:text-slate-100'}`}>Attachments</h2>
                        <p className={`text-xs ${inDraft ? 'text-green-700 dark:text-green-300' : 'text-slate-500 dark:text-slate-400'}`}>
                            {messageAttachments.length} file{messageAttachments.length === 1 ? '' : 's'}
                        </p>
                    </div>
                    {messageAttachments.length > 1 && (
                        <button
                            type="button"
                            onClick={() => downloadMessageAttachment(`${message._id}/attachments.zip`, `${message.subject || 'attachments'}.zip`)}
                            className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-2 text-xs font-semibold transition ${inDraft
                                ? 'border-green-300 dark:border-green-700 bg-white dark:bg-green-900/60 text-green-800 dark:text-green-100 hover:bg-green-100/70 dark:hover:bg-green-900'
                                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-950'}`}
                        >
                            <MailshotIcon name="download" size={20} />
                            Download all
                        </button>
                    )}
                </div>
                <div className="grid gap-2 sm:grid-cols-3 xl:grid-cols-4">
                    {messageAttachments.map((attachment) => {
                        const contentType = String(attachment.content_type || '').toLowerCase();
                        const filename = attachment.filename || 'attachment';
                        const kind = getAttachmentPreviewKind(contentType, filename);
                        const canPreview = Boolean(kind);
                        const openPreview = async () => {
                            if (!canPreview) return;
                            const result = await loadAttachmentPreview({
                                call: downloadAttachmentService.call,
                                path: `${attachment.emailId}/attachments/${attachment.attachment_id}`
                            });
                            if (result.error) {
                                setSnackbar({ open: true, message: result.error, severity: 'error' });
                                return;
                            }
                            setPreviewItem({
                                kind,
                                title: filename,
                                url: result.data,
                                blob: result.blob,
                                objectUrl: result.data
                            });
                        };

                        return (
                            <article
                                key={`${attachment.emailId}-${attachment.attachment_id}`}
                                className={`overflow-hidden rounded-md border shadow-sm ${inDraft
                                    ? 'border-green-200 dark:border-green-700 bg-white/90 dark:bg-green-900/40'
                                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900'}`}
                                onDoubleClick={openPreview}
                            >
                                <button
                                    type="button"
                                    disabled={!canPreview}
                                    onClick={openPreview}
                                    className={`flex h-24 w-full items-center justify-center disabled:cursor-default ${inDraft
                                        ? 'bg-green-100/70 dark:bg-green-900/60'
                                        : 'bg-slate-100 dark:bg-slate-800'}`}
                                    aria-label={canPreview ? `Preview ${filename}` : filename}
                                >
                                    <MailshotFileIcon filename={filename} contentType={contentType} size={64} />
                                </button>
                                <div className="space-y-2 p-2.5">
                                    <div className="min-w-0">
                                        <p className="truncate text-xs font-semibold text-slate-800 dark:text-slate-100" title={filename}>
                                            {filename}
                                        </p>
                                        <p className={`text-xs ${inDraft ? 'text-green-700 dark:text-green-300' : 'text-slate-500 dark:text-slate-400'}`}>
                                            {attachment.size ? `${Math.round(Number(attachment.size) / 1024)} KB` : contentType || 'File'}
                                        </p>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <button
                                            type="button"
                                            onClick={() => downloadMessageAttachment(`${attachment.emailId}/attachments/${attachment.attachment_id}`, filename)}
                                            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md bg-blue-600 px-2 py-1.5 text-xs font-semibold text-white transition hover:bg-blue-700"
                                        >
                                            <MailshotIcon name="download" size={20} />
                                            Download
                                        </button>
                                        <button
                                            type="button"
                                            disabled={!canPreview}
                                            onClick={openPreview}
                                            className={`inline-flex h-8 w-8 items-center justify-center rounded-md border transition ${inDraft
                                                ? 'border-green-200 dark:border-green-700 text-green-700 dark:text-green-200 hover:bg-green-50 dark:hover:bg-green-900/70'
                                                : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-950'}`}
                                            aria-label={canPreview ? `Preview ${filename}` : `No preview for ${filename}`}
                                            title={canPreview ? `Preview ${filename}` : 'Preview unavailable'}
                                        >
                                            <MailshotIcon name="external" size={20} />
                                        </button>
                                    </div>
                                </div>
                            </article>
                        );
                    })}
                </div>
            </footer>
        );
    };
    const renderMessageLinks = (message, { inDraft = false } = {}) => {
        const messageLinks = getEmbeddableLinks(message);
        if (!messageLinks.length) {
            return null;
        }

        return (
            <footer className={inDraft
                ? 'mt-4 w-full border-t border-green-200 dark:border-green-800 pt-4'
                : 'mx-auto mt-3 w-full border-t border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-950/80 px-3 py-4 sm:rounded-md sm:border'}
            >
                <h2 className={`mb-3 text-sm font-semibold ${inDraft ? 'text-green-950 dark:text-green-100' : 'text-slate-900 dark:text-slate-100'}`}>Linked media</h2>
                <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                    {messageLinks.map((link) => (
                        <article
                            key={link.embedUrl}
                            className={`group flex min-w-0 items-center gap-2 rounded-md border p-2 shadow-sm transition ${inDraft
                                ? 'border-green-200 dark:border-green-700 bg-white/90 dark:bg-green-900/40 hover:border-green-300 dark:hover:border-green-600 hover:bg-green-100/70 dark:hover:bg-green-900/70'
                                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-blue-200 dark:hover:border-blue-800 hover:bg-blue-50 dark:hover:bg-blue-950'}`}
                        >
                            <button
                                type="button"
                                onClick={() => setPreviewItem({
                                    kind: 'embed',
                                    title: link.label,
                                    url: link.embedUrl,
                                    sourceUrl: link.url
                                })}
                                className="flex min-w-0 flex-1 items-center gap-2 rounded-md p-1 text-left text-slate-700 dark:text-slate-200"
                            >
                                {link.type === 'youtube'
                                    ? <MailshotFileIcon filename="video.mp4" contentType="video/mp4" size={38} />
                                    : <MailshotFileIcon filename={link.label} contentType="application/zip" size={38} />}
                                <span className="min-w-0 flex-1 overflow-hidden whitespace-nowrap text-xs font-semibold" title={link.label}>
                                    <span className="mailshot-compose-marquee inline-block min-w-full">{link.label}</span>
                                </span>
                            </button>
                            {link.downloadUrl && (
                                <a
                                    href={link.downloadUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    download
                                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-950"
                                    aria-label={`Download ${link.label}`}
                                    title="Download"
                                >
                                    <MailshotIcon name="download" size={20} />
                                </a>
                            )}
                        </article>
                    ))}
                </div>
            </footer>
        );
    };

    return (
        <div className="mailshot-print-root flex h-full min-h-0 flex-col bg-white dark:bg-slate-900">
            <div
                role="toolbar"
                aria-label="Email actions"
                className="mailshot-no-print sticky top-0 z-20 flex shrink-0 flex-wrap items-center justify-center gap-1 border-b border-blue-100 dark:border-blue-800 bg-gradient-to-r from-white dark:from-slate-900 via-blue-50/40 dark:via-blue-950/40 to-white dark:to-slate-900 px-2 py-1.5 backdrop-blur sm:justify-start sm:px-4 lg:py-2"
            >
                <div className="contents sm:flex sm:max-w-full sm:flex-wrap sm:items-center sm:gap-1">
                    <IconButton size="touch" label="Back" className={toolbarButtonClass} onClick={() => navigate(backUrl)}>
                        <MailshotIcon name="back" size={28} />
                    </IconButton>
                    {labels.length > 0 && primaryEmail && (
                        <MoveToLabelMenu
                            emailIds={getCurrentEmailSelectionIds()}
                            labels={labels}
                            appliedLabels={appliedLabels}
                            onRemove={(label) => removeLabel(label, getCurrentEmailSelectionIds())}
                            disabled={removeLabelService.isLoading}
                            buttonLabel="Labels"
                            onMoved={moveToLabel}
                            onMoveConfirmed={confirmMoveToLabel}
                            buttonSize="touch"
                            iconSize={26}
                            buttonClassName={toolbarButtonClass}
                        />
                    )}
                    <IconButton size="touch" label="Delete" className={toolbarButtonClass} onClick={() => setConfirmDeleteOpen(true)}>
                        <MailshotIcon name="delete" size={28} />
                    </IconButton>
                    <IconButton size="touch" label="Mark as unread" className={toolbarButtonClass} onClick={markAsUnread}>
                        <MailshotIcon name="unread" size={28} />
                    </IconButton>
                    {canToggleArchive && (
                        <IconButton size="touch" label={archiveActionLabel} className={toolbarButtonClass} onClick={toggleArchive}>
                            <MailshotIcon name={archiveIconName} size={28} />
                        </IconButton>
                    )}
                    {canToggleSpam && (
                        <IconButton size="touch" label={spamActionLabel} className={toolbarButtonClass} onClick={toggleSpam}>
                            <MailshotIcon name="spam" size={28} />
                        </IconButton>
                    )}
                    {canSnoozeOrMute && (
                        <IconButton size="touch" label="Snooze 1 day" className={toolbarButtonClass} onClick={snoozeCurrent}>
                            <MailshotIcon name="snooze" size={28} />
                        </IconButton>
                    )}
                    {isSnoozedView && (
                        <IconButton size="touch" label="Wake now" className={toolbarButtonClass} onClick={wakeCurrent}>
                            <MailshotIcon name="wake" size={28} />
                        </IconButton>
                    )}
                    {canSnoozeOrMute && (
                        <IconButton size="touch" label="Mute 7 days" className={toolbarButtonClass} onClick={muteCurrent}>
                            <MailshotIcon name="mute" size={28} />
                        </IconButton>
                    )}
                    <IconButton size="touch" label="Print" onClick={() => window.print()} className={`${toolbarButtonClass} print:hidden`}>
                        <MailshotIcon name="print" size={28} />
                    </IconButton>
                </div>
                <div className="contents sm:ml-auto sm:flex sm:shrink-0 sm:items-center sm:gap-1">
                    {readSummaryEnabled && (
                        <IconButton
                            size="touch"
                            label={readSummaryLoading ? 'Preparing read summary' : readAloudReady ? 'Read summary (ready)' : 'Read Summary'}
                            onClick={startCurrentReadSummary}
                            onContextMenu={(event) => openReadSummaryMenu(event, primaryEmail?._id, primaryEmail?.subject)}
                            disabled={readSummaryLoading}
                            className={`${toolbarButtonClass} ${readAloudReady ? 'text-green-600 dark:text-green-300 hover:bg-green-50 dark:hover:bg-green-950' : 'text-blue-600 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-950'}`}
                        >
                            {readSummaryLoading ? <MailshotIcon name="refresh" size={28} active /> : <MailshotIcon name="headphones" size={28} />}
                        </IconButton>
                    )}
                    <IconButton size="touch" label="Reply" className={toolbarButtonClass} onClick={() => openPrimaryReplyDraft('reply')}>
                        <MailshotIcon name="reply" size={28} />
                    </IconButton>
                    <IconButton size="touch" label="Reply all" className={toolbarButtonClass} onClick={() => openPrimaryReplyDraft('reply-all')}>
                        <MailshotIcon name="reply-all" size={28} />
                    </IconButton>
                    <IconButton size="touch" label="Forward" className={toolbarButtonClass} onClick={() => openPrimaryReplyDraft('forward')}>
                        <MailshotIcon name="forward" size={28} />
                    </IconButton>
                </div>
            </div>

            <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-2 py-4 sm:px-6">
                <div className="mx-auto w-full max-w-[min(100%,72rem)]">
                    <div className="mb-4 flex flex-wrap items-center justify-center gap-2 text-center">
                        <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100 sm:text-2xl">{subject}</h1>
                        {primaryEmail.type === 'drafts' ? (
                            <span className="rounded-full border border-green-300 dark:border-green-600 bg-green-50 dark:bg-green-950 px-2.5 py-0.5 text-xs font-semibold text-green-700 dark:text-green-300">
                                Draft
                            </span>
                        ) : (
                            <span className="rounded-full bg-slate-100 dark:bg-slate-800 px-2.5 py-0.5 text-xs font-medium text-slate-600 dark:text-slate-300">
                                {primaryEmail.type || 'inbox'}
                            </span>
                        )}
                    </div>

                    <div className="mb-4 flex flex-wrap items-center justify-center gap-2">
                        {emailLabels.map((label) => (
                            <button
                                key={label}
                                type="button"
                                onClick={() => removeLabel(label, [primaryEmail._id])}
                                disabled={removeLabelService.isLoading}
                                aria-label={`Remove ${getLabelDisplayName(label, labelNameMap)}`}
                                className="rounded-full bg-blue-50 dark:bg-blue-950 px-3 py-1 text-xs font-medium text-blue-700 dark:text-blue-300"
                            >
                                {getLabelDisplayName(label, labelNameMap)} ×
                            </button>
                        ))}
                    </div>

                    <div>
                        {sortedThread.map((message) => {
                            const isDraft = message.type === 'drafts';
                            return (
                                <div key={message._id || message.messageId}>
                                    <ThreadMessage message={message} isLatest={message._id === latestEmailId}>
                                        {isDraft && renderMessageAttachments(message, { inDraft: true })}
                                        {isDraft && renderMessageLinks(message, { inDraft: true })}
                                    </ThreadMessage>
                                    {!isDraft && renderMessageAttachments(message)}
                                    {!isDraft && renderMessageLinks(message)}
                                </div>
                            );
                        })}
                    </div>
                </div>
            </div>

            <AttachmentPreview item={previewItem} onClose={() => setPreviewItem(null)} />

            <ConfirmDialog
                open={confirmDeleteOpen}
                title={type === 'bin' ? 'Delete forever?' : 'Move to Bin?'}
                message={type === 'bin'
                    ? 'Permanently delete this message? This cannot be undone.'
                    : 'Move this message to Bin?'}
                confirmLabel={type === 'bin' ? 'Delete forever' : 'Move to Bin'}
                onConfirm={deleteEmail}
                onCancel={() => setConfirmDeleteOpen(false)}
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

export default ViewEmail;
