import { Mail } from 'lucide-react';

const NoMails = ({ message }) => {
    const title = message?.heading || 'No messages to show';
    const subtitle = message?.subHeading || '';

    return (
        <div className="flex flex-col items-center px-6 py-16 text-center">
            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
                <Mail aria-hidden="true" className="h-6 w-6" strokeWidth={1.75} />
            </div>
            <h2 className="text-base font-semibold text-slate-800 dark:text-slate-100">{title}</h2>
            {subtitle && <p className="mt-1.5 max-w-md text-sm text-slate-500 dark:text-slate-400">{subtitle}</p>}
        </div>
    );
};

export default NoMails;
