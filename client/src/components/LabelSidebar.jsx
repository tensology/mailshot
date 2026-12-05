import { useState } from 'react';
import { NavLink, useSearchParams } from 'react-router-dom';
import useApi from '../hooks/useApi';
import { API_URLS } from '../services/api.urls';
import { useLabels } from '../context/LabelsContext';
import { routes } from '../routes/routes';
import ConfirmDialog from './common/ConfirmDialog';
import Dialog, { DialogActions, DialogButton } from './ui/Dialog';
import Input from './ui/Input';
import MailshotIcon from './ui/MailshotIcon';

const labelNavClass = (isActive) => (
    `flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-sm transition ${
        isActive ? 'bg-blue-600 font-medium text-white' : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
    }`
);

const RESERVED_LABEL_SLUGS = new Set(['archived', 'archive', 'spam']);

const LabelSidebar = ({ counts = {}, onNavigate }) => {
    const [searchParams] = useSearchParams();
    const activeLabel = searchParams.get('label') || '';
    const { labels, refreshLabels } = useLabels();
    const createLabelService = useApi(API_URLS.createLabel);
    const deleteLabelService = useApi(API_URLS.deleteLabel);
    const [open, setOpen] = useState(false);
    const [name, setName] = useState('');
    const [labelToDelete, setLabelToDelete] = useState(null);

    const createLabel = async () => {
        if (!name.trim()) {
            return;
        }

        const result = await createLabelService.call({ name: name.trim() });
        if (!result.error) {
            await refreshLabels();
            setOpen(false);
            setName('');
        }
    };

    const removeLabel = async () => {
        if (!labelToDelete) {
            return;
        }

        const result = await deleteLabelService.call({}, labelToDelete._id);
        if (!result.error) {
            await refreshLabels();
        }
        setLabelToDelete(null);
    };

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <div className="shrink-0 border-b border-slate-100 dark:border-slate-800 px-4 py-2">
                <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Labels</span>
                    <button type="button" onClick={() => setOpen(true)} aria-label="Create label" className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-blue-50 dark:bg-blue-950 text-blue-700 dark:text-blue-300 shadow-sm ring-1 ring-blue-100 dark:ring-blue-900 hover:bg-blue-100 dark:hover:bg-blue-900">
                        <MailshotIcon name="plus" size={20} />
                    </button>
                </div>
            </div>
            <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-2">
                <div className="space-y-1">
                {labels.filter((label) => !RESERVED_LABEL_SLUGS.has(label.slug)).map((label) => {
                    const unread = Number(counts[label.slug] || 0);

                    return (
                        <div key={label._id} className="flex items-center gap-1">
                            <NavLink
                                to={`${routes.emails.path}/allmail?label=${encodeURIComponent(label.slug)}`}
                                onClick={onNavigate}
                                className={labelNavClass(activeLabel === label.slug)}
                            >
                                <MailshotIcon name="tag" size={28} />
                                <span className="min-w-0 flex-1 truncate">{label.name}</span>
                                {unread > 0 && (
                                    <span className={`ml-auto rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${
                                        activeLabel === label.slug ? 'bg-white/20 text-white' : 'bg-blue-600 text-white'
                                    }`}>
                                        {unread}
                                    </span>
                                )}
                            </NavLink>
                            <button
                                type="button"
                                onClick={() => setLabelToDelete(label)}
                                aria-label={`Delete ${label.name}`}
                                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-red-50 dark:hover:bg-red-950 hover:text-red-600 dark:hover:text-red-300"
                            >
                                <MailshotIcon name="delete" size={18} />
                            </button>
                        </div>
                    );
                })}
                </div>
            </div>

            <Dialog
                open={open}
                onClose={() => setOpen(false)}
                title="Create label"
                footer={(
                    <DialogActions>
                        <DialogButton variant="secondary" onClick={() => setOpen(false)}>Cancel</DialogButton>
                        <DialogButton onClick={createLabel}>Create</DialogButton>
                    </DialogActions>
                )}
            >
                <Input
                    id="label-name"
                    label="Label name"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    autoFocus
                />
            </Dialog>

            <ConfirmDialog
                open={Boolean(labelToDelete)}
                title="Delete label?"
                message={labelToDelete
                    ? `Delete "${labelToDelete.name}"? The label will be removed from messages, but the messages will stay in your mailbox.`
                    : ''}
                confirmLabel="Delete label"
                onConfirm={removeLabel}
                onCancel={() => setLabelToDelete(null)}
            />
        </div>
    );
};

export default LabelSidebar;
