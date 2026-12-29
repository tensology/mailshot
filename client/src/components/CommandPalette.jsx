import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, Inbox, Star, Clock, Send, FileText, Archive, ShieldAlert, Trash2, Mail, Users, Pencil, Sun, Moon, Tag } from 'lucide-react';
import { useLabels } from '../context/LabelsContext';
import { useCompose } from '../context/ComposeContext';
import { useTheme } from '../context/ThemeContext';
import { routes } from '../routes/routes';

const CommandPalette = () => {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [activeIndex, setActiveIndex] = useState(0);
    const inputRef = useRef(null);
    const navigate = useNavigate();
    const { labels } = useLabels();
    const { openCompose } = useCompose();
    const { theme, setTheme } = useTheme();

    useEffect(() => {
        const onKeyDown = (event) => {
            if ((event.metaKey || event.ctrlKey) && String(event.key || '').toLowerCase() === 'k') {
                event.preventDefault();
                setOpen((prev) => {
                    const next = !prev;
                    if (next) {
                        setQuery('');
                        setActiveIndex(0);
                    }
                    return next;
                });
                return;
            }
            if (open && event.key === 'Escape') {
                event.preventDefault();
                setOpen(false);
            }
        };

        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [open]);

    useEffect(() => {
        if (open) {
            window.requestAnimationFrame(() => inputRef.current?.focus());
        }
    }, [open]);

    const items = useMemo(() => {
        const base = [
            { id: 'compose', label: 'Compose new email', section: 'Actions', icon: Pencil, run: () => openCompose() },
            {
                id: 'theme',
                label: theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode',
                section: 'Actions',
                icon: theme === 'dark' ? Sun : Moon,
                run: () => setTheme(theme === 'dark' ? 'light' : 'dark')
            },
            { id: 'inbox', label: 'Go to Inbox', section: 'Mailboxes', icon: Inbox, run: () => navigate(`${routes.emails.path}/inbox`) },
            { id: 'unread', label: 'Go to Unread Inbox', section: 'Mailboxes', icon: Mail, run: () => navigate(`${routes.emails.path}/inbox?unread=true`) },
            { id: 'starred', label: 'Go to Starred', section: 'Mailboxes', icon: Star, run: () => navigate(`${routes.emails.path}/starred`) },
            { id: 'snoozed', label: 'Go to Snoozed', section: 'Mailboxes', icon: Clock, run: () => navigate(`${routes.emails.path}/snoozed`) },
            { id: 'sent', label: 'Go to Sent', section: 'Mailboxes', icon: Send, run: () => navigate(`${routes.emails.path}/sent`) },
            { id: 'drafts', label: 'Go to Drafts', section: 'Mailboxes', icon: FileText, run: () => navigate(`${routes.emails.path}/drafts`) },
            { id: 'archived', label: 'Go to Archived', section: 'Mailboxes', icon: Archive, run: () => navigate(`${routes.emails.path}/archived`) },
            { id: 'spam', label: 'Go to Spam', section: 'Mailboxes', icon: ShieldAlert, run: () => navigate(`${routes.emails.path}/spam`) },
            { id: 'bin', label: 'Go to Bin', section: 'Mailboxes', icon: Trash2, run: () => navigate(`${routes.emails.path}/bin`) },
            { id: 'allmail', label: 'Go to All Mail', section: 'Mailboxes', icon: Mail, run: () => navigate(`${routes.emails.path}/allmail`) },
            { id: 'contacts', label: 'Go to Contacts', section: 'Mailboxes', icon: Users, run: () => navigate(routes.contacts.path) }
        ];

        const labelItems = (labels || []).map((label) => ({
            id: `label:${label.slug}`,
            label: `Label: ${label.name}`,
            section: 'Labels',
            icon: Tag,
            run: () => navigate(`${routes.emails.path}/allmail?label=${encodeURIComponent(label.slug)}`)
        }));

        const all = [...base, ...labelItems];
        const needle = query.trim().toLowerCase();
        if (!needle) {
            return all;
        }

        const filtered = all.filter((item) => item.label.toLowerCase().includes(needle));
        filtered.push({
            id: `search:${needle}`,
            label: `Search all mail for "${query.trim()}"`,
            section: 'Search',
            icon: Search,
            run: () => navigate(`${routes.emails.path}/allmail?search=${encodeURIComponent(query.trim())}`)
        });
        return filtered;
    }, [labels, navigate, openCompose, query, setTheme, theme]);

    useEffect(() => {
        setActiveIndex(0);
    }, [query]);

    if (!open) {
        return null;
    }

    const executeItem = (item) => {
        if (!item) return;
        setOpen(false);
        item.run();
    };

    const handleInputKeyDown = (event) => {
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            setActiveIndex((prev) => (items.length ? (prev + 1) % items.length : 0));
        } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            setActiveIndex((prev) => (items.length ? (prev - 1 + items.length) % items.length : 0));
        } else if (event.key === 'Enter') {
            event.preventDefault();
            executeItem(items[activeIndex] || items[0]);
        }
    };

    return (
        <div
            className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/45 px-4 pt-[12vh] backdrop-blur-[1px]"
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) {
                    setOpen(false);
                }
            }}
        >
            <div
                role="dialog"
                aria-modal="true"
                aria-label="Quick command palette"
                className="w-full max-w-lg overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900"
            >
                <div className="flex items-center gap-2.5 border-b border-slate-200 px-3.5 py-3 dark:border-slate-800">
                    <Search className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                    <input
                        ref={inputRef}
                        type="text"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        onKeyDown={handleInputKeyDown}
                        placeholder="Jump to folder, label, action, or search mail..."
                        className="w-full bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100"
                    />
                    <kbd className="hidden rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-500 sm:inline dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400">
                        Esc
                    </kbd>
                </div>

                <div className="scrollbar-thin max-h-80 overflow-y-auto py-1.5">
                    {items.map((item, idx) => {
                        const Icon = item.icon;
                        const isActive = idx === activeIndex;
                        return (
                            <button
                                key={item.id}
                                type="button"
                                onMouseEnter={() => setActiveIndex(idx)}
                                onClick={() => executeItem(item)}
                                className={`flex w-full items-center gap-3 px-3.5 py-2 text-left text-sm transition ${
                                    isActive
                                        ? 'bg-blue-600 text-white'
                                        : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800'
                                }`}
                            >
                                <Icon className={`h-4 w-4 shrink-0 ${isActive ? 'text-white' : 'text-slate-400'}`} aria-hidden="true" />
                                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                                <span className={`shrink-0 text-xs ${isActive ? 'text-blue-100' : 'text-slate-400'}`}>
                                    {item.section}
                                </span>
                            </button>
                        );
                    })}
                </div>
            </div>
        </div>
    );
};

export default CommandPalette;
