import { NavLink, useLocation } from 'react-router-dom';
import { routes } from '../routes/routes';
import MailshotIcon from './ui/MailshotIcon';

const ContactSidebar = ({ onNavigate }) => {
    const location = useLocation();
    const isActive = location.pathname === routes.contacts.path;

    return (
        <NavLink
            to={routes.contacts.path}
            onClick={onNavigate}
            className={`my-2 flex min-h-10 items-center gap-3 rounded-md px-3 py-1.5 text-sm font-medium transition ${
                isActive ? 'bg-blue-600 text-white' : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
        >
            <MailshotIcon name="users" size={22} />
            Contacts
        </NavLink>
    );
};

export default ContactSidebar;
