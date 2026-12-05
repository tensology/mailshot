import { useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import Button from '../components/ui/Button';
import Input from '../components/ui/Input';
import Spinner from '../components/ui/Spinner';
import MailshotIcon from '../components/ui/MailshotIcon';

const Login = () => {
    const { login, isAuthenticated, isLoading } = useAuth();
    const navigate = useNavigate();
    const location = useLocation();
    const redirectTo = location.state?.from || '/emails/inbox';

    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');
    const [submitting, setSubmitting] = useState(false);

    if (!isLoading && isAuthenticated) {
        return <Navigate to={redirectTo} replace />;
    }

    const handleSubmit = async (event) => {
        event.preventDefault();
        setError('');
        setSubmitting(true);

        try {
            await login(username.trim(), password);
            navigate(redirectTo, { replace: true });
        } catch (requestError) {
            const message = typeof requestError?.response?.data === 'string'
                ? requestError.response.data
                : requestError?.message || 'Login failed';
            setError(message);
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div className="flex min-h-[100dvh] items-center justify-center bg-gradient-to-b from-slate-100 dark:from-slate-800 to-slate-50 dark:to-slate-950 px-4 py-8">
            <div className="w-full max-w-md rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-xl sm:p-8">
                <div className="mb-6 flex items-center gap-3">
                    <MailshotIcon name="mail" size={44} />
                    <div>
                        <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Sign in to Mailshot</h1>
                        <p className="text-sm text-slate-500 dark:text-slate-400">Use your Mailshot account credentials</p>
                    </div>
                </div>

                {error && (
                    <div
                        role="alert"
                        className="mb-4 rounded-md border border-pink-200 dark:border-pink-800 bg-pink-50 dark:bg-pink-950/60 px-3 py-2 text-center text-sm text-pink-700 dark:text-pink-300"
                    >
                        {error}
                    </div>
                )}

                <form onSubmit={handleSubmit} className="space-y-4">
                    <Input
                        id="username"
                        label="Email"
                        type="email"
                        value={username}
                        onChange={(event) => setUsername(event.target.value)}
                        autoComplete="username"
                        required
                    />
                    <Input
                        id="password"
                        label="Password"
                        type="password"
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        autoComplete="current-password"
                        required
                    />
                    <Button type="submit" className="w-full" disabled={submitting}>
                        {submitting ? <Spinner size={18} className="border-white/30 border-t-white" /> : 'Sign in'}
                    </Button>
                </form>
            </div>
        </div>
    );
};

export default Login;
