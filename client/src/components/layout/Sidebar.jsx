import { NavLink, useParams, useSearchParams } from 'react-router-dom';
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Pencil } from 'lucide-react';
import { MORE_SIDEBAR, PRIMARY_SIDEBAR } from '../../config/sidebar.config';
import { routes } from '../../routes/routes';
import { useLayout } from '../../context/LayoutContext';
import { useCompose } from '../../context/ComposeContext';
import useApi from '../../hooks/useApi';
import { API_URLS } from '../../services/api.urls';
import LabelSidebar from '../LabelSidebar';
import ContactSidebar from '../ContactSidebar';
import ComposeMail from '../ComposeMail';
import { setMailshotFaviconBadge } from '../../utils/faviconBadge';
import { notifyNewUnreadMail } from '../../utils/desktopNotifications';
import MailshotIcon from '../ui/MailshotIcon';

const navClass = ({ isActive }) => (
    `flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition ${
        isActive ? 'bg-blue-600 text-white' : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
    }`
);

const MIN_MAILBOX_SHARE = 20;
const MAX_MAILBOX_SHARE = 80;

const Sidebar = ({ onSent }) => {
    const { type } = useParams();
    const [searchParams] = useSearchParams();
    const activeLabel = searchParams.get('label') || '';
    const { isMobile, sidebarOpen, closeSidebar } = useLayout();
    const { openCompose } = useCompose();
    const getMailboxCountsService = useApi(API_URLS.getMailboxCounts);
    const [counts, setCounts] = useState({ inbox_unread: 0 });
    const previousUnreadRef = useRef(0);
    const moreFolderActive = MORE_SIDEBAR.some((item) => item.name === type);
    const [showMore, setShowMore] = useState(moreFolderActive);
    const [mailboxShare, setMailboxShare] = useState(50);
    const splitRef = useRef(null);
    const resizeStart = useRef(null);

    useEffect(() => {
        if (moreFolderActive) {
            setShowMore(true);
        }
    }, [moreFolderActive]);

    useEffect(() => {
        const refreshCounts = () => getMailboxCountsService.call({}, '', { silent: true }).then((result) => {
            if (!result.error) {
                setCounts(result.data || { inbox_unread: 0 });
            }
        });

        refreshCounts();
        window.addEventListener('mailshot:counts-refresh', refreshCounts);
        return () => window.removeEventListener('mailshot:counts-refresh', refreshCounts);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [type]);

    useEffect(() => {
        const next = Number(counts.inbox_unread) || 0;
        setMailshotFaviconBadge(next);
        if (next > previousUnreadRef.current) {
            notifyNewUnreadMail(next);
        }
        previousUnreadRef.current = next;
    }, [counts.inbox_unread]);

    const handleCompose = () => {
        openCompose();
        if (isMobile) {
            closeSidebar();
        }
    };

    const handleNavigate = () => {
        if (isMobile) {
            closeSidebar();
        }
    };

    const resizeMailboxes = (share) => {
        setMailboxShare(Math.min(MAX_MAILBOX_SHARE, Math.max(MIN_MAILBOX_SHARE, Math.round(share))));
    };

    const startResize = (event) => {
        if (event.button !== 0 || !event.isPrimary) {
            return;
        }

        const divider = event.currentTarget;
        const availableHeight = splitRef.current.clientHeight - divider.offsetHeight;
        if (availableHeight > 0) {
            resizeStart.current = { y: event.clientY, mailboxShare, availableHeight };
            divider.setPointerCapture(event.pointerId);
        }
    };

    const moveDivider = (event) => {
        const start = resizeStart.current;
        if (start && event.currentTarget.hasPointerCapture(event.pointerId)) {
            resizeMailboxes(start.mailboxShare + (event.clientY - start.y) / start.availableHeight * 100);
        }
    };

    const resizeWithKeyboard = (event) => {
        const shares = {
            ArrowUp: mailboxShare - 5,
            ArrowDown: mailboxShare + 5,
            Home: MIN_MAILBOX_SHARE,
            End: MAX_MAILBOX_SHARE,
        };
        if (Object.hasOwn(shares, event.key)) {
            event.preventDefault();
            resizeMailboxes(shares[event.key]);
        }
    };

    const renderFolder = (item) => {
        const active = type === item.name && !(item.name === 'allmail' && activeLabel);
        const unread = Number(counts.system_unread?.[item.name] ?? (
            item.name === 'inbox' ? counts.inbox_unread : 0
        ));

        return (
            <NavLink
                key={item.name}
                to={`${routes.emails.path}/${item.name}`}
                className={navClass({ isActive: active })}
                onClick={handleNavigate}
            >
                <MailshotIcon name={item.icon} size={28} />
                <span className="min-w-0 flex-1 truncate">{item.title}</span>
                {item.name !== 'bin' && unread > 0 && (
                    <span className={`ml-auto rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${
                        active ? 'bg-white/20 text-white' : 'bg-blue-600 text-white'
                    }`}>
                        {unread}
                    </span>
                )}
            </NavLink>
        );
    };

    return (
        <>
            {sidebarOpen && isMobile && (
                <button
                    type="button"
                    aria-label="Close menu"
                    className="fixed inset-0 z-40 bg-slate-900/40 backdrop-blur-[1px]"
                    onClick={closeSidebar}
                />
            )}

            <aside
                className={`flex flex-col border-r border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 transition-all duration-200 ${
                    isMobile
                        ? `fixed inset-y-0 left-0 z-50 w-[min(18rem,88vw)] ${sidebarOpen ? 'translate-x-0' : '-translate-x-full pointer-events-none'}`
                        : `${sidebarOpen ? 'w-64 shrink-0' : 'w-0 shrink-0 overflow-hidden border-r-0 pointer-events-none'}`
                }`}
            >
                <div className="min-w-[16rem] shrink-0 border-b border-slate-100 dark:border-slate-800 px-4 py-4 lg:pt-5">
                    <button
                        type="button"
                        onClick={handleCompose}
                        className="flex w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-700 via-blue-600 to-cyan-500 px-4 py-2.5 text-sm font-semibold text-white shadow-sm shadow-blue-200 dark:shadow-none transition hover:brightness-105"
                    >
                        <Pencil aria-hidden="true" className="h-5 w-5" strokeWidth={2.25} />
                        Compose
                    </button>
                </div>

                <div
                    ref={splitRef}
                    className="grid min-h-0 min-w-[16rem] flex-1"
                    style={{ gridTemplateRows: isMobile
                        ? 'minmax(0, 1fr) 1px minmax(0, 1fr)'
                        : `minmax(0, ${mailboxShare}fr) 24px minmax(0, ${100 - mailboxShare}fr)` }}
                >
                    <nav id="sidebar-mailboxes" aria-label="Mailboxes" className="scrollbar-thin min-h-0 space-y-1 overflow-y-auto overscroll-contain px-3 py-3">
                        {PRIMARY_SIDEBAR.map(renderFolder)}
                        <button
                            type="button"
                            aria-expanded={showMore}
                            onClick={() => setShowMore((open) => !open)}
                            className="flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-sm font-medium text-slate-600 dark:text-slate-300 transition hover:bg-slate-100 dark:hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-blue-200 dark:focus:ring-blue-800"
                        >
                            <ChevronDown aria-hidden="true" className={`h-5 w-5 shrink-0 transition-transform ${showMore ? 'rotate-180' : ''}`} />
                            <span>{showMore ? 'Hide' : 'Show more'}</span>
                        </button>
                        {showMore && MORE_SIDEBAR.map(renderFolder)}
                    </nav>
                    {isMobile ? (
                        <div className="bg-slate-200 dark:bg-slate-700" />
                    ) : (
                        <div
                            role="separator"
                            aria-label="Resize mailboxes and labels"
                            aria-orientation="horizontal"
                            aria-controls="sidebar-mailboxes"
                            aria-valuemin={MIN_MAILBOX_SHARE}
                            aria-valuemax={MAX_MAILBOX_SHARE}
                            aria-valuenow={mailboxShare}
                            tabIndex={sidebarOpen ? 0 : -1}
                            onPointerDown={startResize}
                            onPointerMove={moveDivider}
                            onLostPointerCapture={() => { resizeStart.current = null; }}
                            onKeyDown={resizeWithKeyboard}
                            className="relative flex touch-none select-none items-center justify-center cursor-row-resize focus-visible:-outline-offset-2"
                        >
                            <span aria-hidden="true" className="absolute inset-x-0 h-px bg-slate-200 dark:bg-slate-700" />
                            <span aria-hidden="true" className="relative h-1 w-8 rounded-full bg-slate-500 dark:bg-slate-400" />
                        </div>
                    )}
                    <LabelSidebar
                        counts={counts.label_unread || {}}
                        onNavigate={handleNavigate}
                    />
                </div>
                <div className="min-w-[16rem] shrink-0 border-t border-slate-200 dark:border-slate-700 px-3">
                    <ContactSidebar onNavigate={handleNavigate} />
                </div>

                <ComposeMail onSent={onSent} />
            </aside>
        </>
    );
};

export default Sidebar;
