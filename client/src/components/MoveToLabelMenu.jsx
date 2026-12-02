import { useEffect, useRef, useState } from 'react';
import useApi from '../hooks/useApi';
import { API_URLS } from '../services/api.urls';
import IconButton from './ui/IconButton';
import Dialog, { DialogActions, DialogButton } from './ui/Dialog';
import { getLabelDisplayName } from '../utils/labels';
import { requestMailboxCountsRefresh } from '../utils/emailListCache';
import MailshotIcon from './ui/MailshotIcon';

const MoveToLabelMenu = ({
    emailIds = [],
    selectionPayload = null,
    selectionCount,
    labels = [],
    appliedLabels,
    onRemove,
    onMoved,
    onMoveConfirmed,
    disabled = false,
    buttonLabel = 'Move to',
    buttonSize = 'md',
    buttonClassName = '',
    iconSize = 22
}) => {
    const [open, setOpen] = useState(false);
    const [moving, setMoving] = useState(false);
    const [pendingRule, setPendingRule] = useState(null);
    const [ruleSaving, setRuleSaving] = useState(false);
    const [ruleMatchMode, setRuleMatchMode] = useState('from'); // from | domain
    const menuRef = useRef(null);
    const moveToLabelService = useApi(API_URLS.moveEmailsToLabel);
    const createLabelRuleService = useApi(API_URLS.createLabelRule);
    const hasSelection = Boolean(selectionPayload) || emailIds.length > 0;
    const selectedCount = Number(selectionCount) || emailIds.length;

    useEffect(() => {
        if (!open) {
            return undefined;
        }

        const onPointerDown = (event) => {
            if (menuRef.current && !menuRef.current.contains(event.target)) {
                setOpen(false);
            }
        };

        document.addEventListener('mousedown', onPointerDown);
        return () => document.removeEventListener('mousedown', onPointerDown);
    }, [open]);

    const moveToLabel = (labelSlug) => {
        if (!hasSelection || !labelSlug || moving) {
            return;
        }

        setMoving(true);
        setOpen(false);

        const payload = selectionPayload
            ? { ...selectionPayload, label: labelSlug }
            : { ids: emailIds, label: labelSlug };

        moveToLabelService.call(payload, '', { silent: true }).then((result) => {
            setMoving(false);
            const affectedCount = Number(result.data?.updated ?? selectedCount);
            if (result.error) {
                if (onMoved) {
                    onMoved(labelSlug, emailIds, result.error, affectedCount);
                }
                return;
            }

            requestMailboxCountsRefresh();

            if (Array.isArray(result.data?.senders) && result.data.senders.length > 0) {
                setRuleMatchMode('from');
                setPendingRule({
                    label: result.data.label || labelSlug,
                    senders: result.data.senders
                });
            }

            if (onMoved) {
                onMoved(labelSlug, emailIds, '', affectedCount);
            }
            if (onMoveConfirmed) {
                onMoveConfirmed(labelSlug, emailIds, affectedCount);
            }
        });
    };

    const dismissRulePrompt = () => {
        setPendingRule(null);
        setRuleSaving(false);
    };

    const createRule = async () => {
        if (!pendingRule) {
            return;
        }

        setRuleSaving(true);
        const payload = ruleMatchMode === 'domain' && pendingRule.senders?.[0]
            ? {
                from_domain: String(pendingRule.senders[0]).split('@')[1] || '',
                label: pendingRule.label
            }
            : {
                from: pendingRule.senders,
                label: pendingRule.label
            };
        const result = await createLabelRuleService.call(payload, '', { silent: true });

        setRuleSaving(false);
        if (result.error) {
            if (onMoved) {
                onMoved(pendingRule.label, emailIds, result.error);
            }
            return;
        }

        dismissRulePrompt();
    };

    if (!labels.length) {
        return null;
    }

    return (
        <>
            {hasSelection && <div
                className="relative shrink-0"
                ref={menuRef}
                onKeyDown={(event) => {
                    if (open && event.key === 'Escape') {
                        event.stopPropagation();
                        setOpen(false);
                        menuRef.current?.querySelector('button')?.focus();
                    }
                }}
            >
                <IconButton
                    label={buttonLabel}
                    size={buttonSize}
                    className={buttonClassName}
                    disabled={disabled}
                    aria-expanded={open}
                    onClick={() => setOpen((value) => !value)}
                >
                    <MailshotIcon name="tag" size={iconSize} />
                </IconButton>

                {open && (
                    <div
                        role="group"
                        aria-label={buttonLabel}
                        className="fixed inset-x-3 z-20 mt-1 max-h-[min(50dvh,20rem)] overflow-y-auto rounded-md bg-white dark:bg-slate-900 py-1 shadow-lg sm:absolute sm:left-0 sm:right-auto sm:top-full sm:min-w-48"
                    >
                        <p className="px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                            {buttonLabel}
                        </p>
                        {labels.map((label) => {
                            const applied = appliedLabels?.get(label.slug) ?? false;
                            const name = getLabelDisplayName(label.slug, new Map([[label.slug, label.name]]));
                            return (
                                <button
                                    key={label._id}
                                    type="button"
                                    aria-disabled={disabled || moving}
                                    aria-pressed={appliedLabels ? applied : undefined}
                                    onClick={() => {
                                        if (disabled || moving) return;
                                        if (applied && onRemove) onRemove(label.slug);
                                        else moveToLabel(label.slug);
                                    }}
                                    className={`flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left text-sm text-slate-700 focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-blue-500 aria-disabled:opacity-60 dark:text-slate-200 sm:min-h-9 ${applied ? 'bg-blue-50 hover:bg-blue-100 dark:bg-blue-950 dark:hover:bg-blue-900' : 'hover:bg-slate-50 dark:hover:bg-slate-950'}`}
                                >
                                    <span className="h-3.5 w-3.5 shrink-0 rounded-full shadow-sm" style={{ backgroundColor: label.color || '#64748b' }} />
                                    <span className="flex-1 truncate" title={name}>{name}</span>
                                    {applied && (
                                        <span aria-hidden="true" className="shrink-0 font-semibold text-green-700 dark:text-green-300">
                                            {applied === 'mixed' ? '−' : '✓'}
                                        </span>
                                    )}
                                </button>
                            );
                        })}
                    </div>
                )}
            </div>}

            <Dialog
                open={Boolean(pendingRule)}
                onClose={dismissRulePrompt}
                title="Create label rule?"
                footer={(
                    <DialogActions>
                        <DialogButton variant="secondary" onClick={dismissRulePrompt} disabled={ruleSaving}>
                            Just move this time
                        </DialogButton>
                        <DialogButton onClick={createRule} disabled={ruleSaving}>
                            Create rule
                        </DialogButton>
                    </DialogActions>
                )}
            >
                <p className="text-sm leading-6 text-slate-600 dark:text-slate-300">
                    {pendingRule?.senders?.length === 1
                        ? `Automatically move future emails from ${pendingRule.senders[0]} to ${getLabelDisplayName(pendingRule.label, new Map(labels.map((label) => [label.slug, label.name])))}?`
                        : `Automatically move future emails from these ${pendingRule?.senders?.length || 0} senders to ${getLabelDisplayName(pendingRule?.label, new Map(labels.map((label) => [label.slug, label.name])))}?`}
                </p>
                {pendingRule?.senders?.length === 1 && String(pendingRule.senders[0]).includes('@') && (
                    <label className="mt-3 flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
                        <input
                            type="checkbox"
                            checked={ruleMatchMode === 'domain'}
                            onChange={(event) => setRuleMatchMode(event.target.checked ? 'domain' : 'from')}
                            className="h-4 w-4 rounded border-slate-300 dark:border-slate-600 text-blue-600 dark:text-blue-300 focus:ring-blue-500"
                        />
                        Match entire @{String(pendingRule.senders[0]).split('@')[1]} domain
                    </label>
                )}
                {pendingRule?.senders?.length > 1 && (
                    <div className="mt-3 max-h-32 overflow-y-auto rounded-md bg-slate-50 dark:bg-slate-950 p-2 text-xs text-slate-600 dark:text-slate-300">
                        {pendingRule.senders.map((sender) => (
                            <div key={sender} className="truncate py-0.5">{sender}</div>
                        ))}
                    </div>
                )}
            </Dialog>
        </>
    );
};

export default MoveToLabelMenu;
