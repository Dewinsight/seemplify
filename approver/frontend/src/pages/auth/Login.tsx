import { ProductMark } from '../../components/ProductMark';
import React, { useEffect, useState } from 'react';
import { useNavigate, Link, useSearchParams } from 'react-router-dom';
import api from '../../api';
import { useAuth } from '../../context/AuthContext';

const Login: React.FC = () => {
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);
    const [localAuthEnabled, setLocalAuthEnabled] = useState(false);
    const [searchParams] = useSearchParams();
    const navigate = useNavigate();
    const { login } = useAuth();

    useEffect(() => {
        const oidcError = searchParams.get('error');
        if (oidcError) setError(oidcError);
        api.get('/auth/oidc/status')
            .then((response) => setLocalAuthEnabled(response.data?.localAuthEnabled === true))
            .catch(() => setLocalAuthEnabled(false));
    }, [searchParams]);

    const startSingleSignOn = () => {
        const returnTo = `${window.location.origin}/`;
        window.location.assign(`/api/auth/oidc/start?returnTo=${encodeURIComponent(returnTo)}`);
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setLoading(true);
        setError('');

        try {
            const response = await api.post('/auth/login', { email, password });
            const { user, organizations, needsOnboarding } = response.data;
            login(user, organizations || []);

            if (needsOnboarding) {
                navigate('/setup');
            } else {
                navigate('/');
            }
        } catch (err: any) {
            console.error(err);
            if (err.response?.data?.needsVerification) {
                navigate('/verify', { state: { email: err.response.data.email || email } });
                return;
            }
            setError(err.response?.data?.error || 'Login failed');
        } finally {
            setLoading(false);
        }
    };

    return (
        <div style={{ maxWidth: '400px', margin: '4rem auto', textAlign: 'center' }}>
            <div style={{ marginBottom: '2rem' }}>
                <span style={{ display: 'inline-block', marginBottom: '1rem' }}><ProductMark size={48} /></span>
                <h1 style={{ fontFamily: 'var(--suite-font)', fontWeight: 800, fontSize: '2rem', color: 'var(--text-primary)', margin: 0, lineHeight: 1 }}>MOSAIC</h1>
            </div>
            <h2 style={{ marginBottom: '2rem', color: 'var(--text-primary)' }}>Welcome Back</h2>
            <div className="glass-panel">
                {error && <p role="alert" style={{ color: '#c24141', margin: '0 0 1rem 0' }}>{error}</p>}
                <button type="button" className="btn-primary" style={{ width: '100%' }} onClick={startSingleSignOn}>
                    Continue with Seemplify
                </button>
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem', lineHeight: 1.5, margin: '0.85rem 0 0' }}>
                    Use your Seemplify account and organization access.
                </p>
                {localAuthEnabled && <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', margin: '1.25rem 0', color: 'var(--text-secondary)', fontSize: '0.8rem' }}>
                    <span style={{ height: 1, background: 'var(--glass-border)', flex: 1 }} />
                    Local account
                    <span style={{ height: 1, background: 'var(--glass-border)', flex: 1 }} />
                </div>}
                {localAuthEnabled && <form onSubmit={handleSubmit}>
                    <input
                        type="email"
                        placeholder="Email Address"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                    />
                    <input
                        type="password"
                        placeholder="Password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                    />
                    <button type="submit" className="btn-primary" style={{ width: '100%' }} disabled={loading}>
                        {loading ? 'Logging in...' : 'Login'}
                    </button>
                </form>}
                {localAuthEnabled && <p style={{ marginTop: '1rem', color: 'var(--text-secondary)' }}>
                    Don't have an account? <Link to="/register" style={{ color: 'var(--accent)' }}>Register</Link>
                </p>}
                {localAuthEnabled && <p style={{ marginTop: '0.5rem', color: 'var(--text-secondary)' }}>
                    Forgot your password? <Link to="/forgot-password" style={{ color: 'var(--accent)' }}>Reset it here</Link>
                </p>}
            </div>
            <p style={{ marginTop: '1.5rem', color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
                <Link
                    to="/docs"
                    style={{
                        color: 'var(--accent)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.35rem',
                        textDecoration: 'none',
                    }}
                >
                    <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph" width="15" height="15"><path fillRule="evenodd" d="M2 12A10 10 0 0 0 12 22A10 10 0 0 0 22 12A10 10 0 0 0 12 2A10 10 0 0 0 2 12ZM12 5.75Q8.15 5.75 8.15 9.4A1.05 1.05 0 0 0 9.2 10.45A1.05 1.05 0 0 0 10.25 9.4Q10.25 7.85 12 7.85Q13.75 7.85 13.75 9.3Q13.75 9.83 12.75 10.56Q10.95 11.88 10.95 13.4A1.05 1.05 0 0 0 11.26 14.14A1.05 1.05 0 0 0 12 14.45A1.05 1.05 0 0 0 13.05 13.4Q13.05 12.94 13.99 12.25Q15.85 10.9 15.85 9.3Q15.85 5.75 12 5.75ZM13.05 17L13.05 16.9A1.05 1.05 0 0 0 12 15.85A1.05 1.05 0 0 0 10.95 16.9L10.95 17A1.05 1.05 0 0 0 12 18.05A1.05 1.05 0 0 0 13.05 17Z" /></svg>
                    Help &amp; Documentation
                </Link>
            </p>
        </div>
    );
};

export default Login;
