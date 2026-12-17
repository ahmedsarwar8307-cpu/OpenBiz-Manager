import React, { useState } from 'react';
import { ArrowRight, Building2, Lock, Mail, RotateCcw, ShieldCheck } from 'lucide-react';
import { getSupabaseClient, isSupabaseConfigured } from '../lib/supabase';

interface AuthEntryViewProps {
  onEnterDemo: () => void;
  onAuthenticated: () => void;
}

type AuthTab = 'signin' | 'signup' | 'recovery';

export const AuthEntryView: React.FC<AuthEntryViewProps> = ({
  onEnterDemo,
  onAuthenticated,
}) => {
  const [tab, setTab] = useState<AuthTab>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const sb = getSupabaseClient();
    if (!sb) {
      setError('Supabase environment variables are not configured in this environment.');
      return;
    }

    setLoading(true);
    try {
      if (tab === 'signin') {
        const { error: signInErr } = await sb.auth.signInWithPassword({ email: email.trim(), password });
        if (signInErr) throw signInErr;
        onAuthenticated();
      } else if (tab === 'signup') {
        const { error: signUpErr } = await sb.auth.signUp({ email: email.trim(), password });
        if (signUpErr) throw signUpErr;
        setNotice('Account created. Check your inbox to confirm your email address, then sign in.');
        setTab('signin');
      } else {
        const { error: resetErr } = await sb.auth.resetPasswordForEmail(email.trim());
        if (resetErr) throw resetErr;
        setNotice('Password recovery instructions have been sent if an account exists for that email.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication request failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-6">
      <div className="w-full max-w-4xl grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Owner Sign-In Card */}
        <section className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-2.5 text-slate-900 dark:text-slate-100">
              <div className="h-9 w-9 rounded-lg bg-slate-900 dark:bg-blue-600 text-white flex items-center justify-center">
                <Building2 className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-xl font-semibold tracking-tight">OpenBiz Manager</h1>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Live Cloud Workspace · Supabase Auth &amp; PostgreSQL RLS
                </p>
              </div>
            </div>

            <div className="mt-6 flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg w-fit">
              <button
                type="button"
                onClick={() => { setTab('signin'); setError(null); setNotice(null); }}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  tab === 'signin'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Owner Sign-In
              </button>
              <button
                type="button"
                onClick={() => { setTab('signup'); setError(null); setNotice(null); }}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  tab === 'signup'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Create Account
              </button>
              <button
                type="button"
                onClick={() => { setTab('recovery'); setError(null); setNotice(null); }}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  tab === 'recovery'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Recover Access
              </button>
            </div>

            {!isSupabaseConfigured ? (
              <div className="mt-6 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-4 text-sm text-slate-700 dark:text-slate-300 space-y-2">
                <p className="font-medium text-slate-900 dark:text-slate-100">
                  Supabase environment variables are not configured yet.
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  To connect a real cloud database, set <code className="font-mono">VITE_SUPABASE_URL</code> and{' '}
                  <code className="font-mono">VITE_SUPABASE_ANON_KEY</code> in your environment and apply the SQL migrations.
                  You can use the isolated Demo Workspace on the right immediately without cloud credentials.
                </p>
              </div>
            ) : null}

            <form onSubmit={handleSubmit} className="mt-6 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5" htmlFor="auth-email">
                  Email Address
                </label>
                <div className="relative">
                  <Mail className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="auth-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="owner@yourcompany.com"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 pl-9 pr-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>

              {tab !== 'recovery' ? (
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5" htmlFor="auth-password">
                    Password
                  </label>
                  <div className="relative">
                    <Lock className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="auth-password"
                      type="password"
                      required
                      minLength={8}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Minimum 8 characters"
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 pl-9 pr-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>
                </div>
              ) : null}

              {error ? (
                <div role="alert" className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/60 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                  {error}
                </div>
              ) : null}

              {notice ? (
                <div role="status" className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/60 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                  {notice}
                </div>
              ) : null}

              <button
                type="submit"
                disabled={loading || !isSupabaseConfigured}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed px-4 py-2.5 text-sm font-medium text-white transition-colors"
              >
                {loading
                  ? 'Please wait...'
                  : tab === 'signin'
                    ? 'Sign In to Live Workspace'
                    : tab === 'signup'
                      ? 'Create Owner Account'
                      : 'Send Recovery Link'}
                <ArrowRight className="h-4 w-4" />
              </button>
            </form>
          </div>

          <div className="mt-6 pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <ShieldCheck className="h-4 w-4 shrink-0 text-slate-400" />
            <span>Real business records are isolated per tenant using PostgreSQL Row Level Security.</span>
          </div>
        </section>

        {/* Isolated Demo Workspace Card */}
        <section className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 flex flex-col justify-between">
          <div>
            <p className="text-xs font-medium text-blue-600 dark:text-blue-400">
              Isolated Sandbox Environment
            </p>
            <h2 className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100">
              Explore Demo Workspace
            </h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              Evaluate full accounting, invoicing, payments, projects, and reporting workflows immediately using local browser storage and realistic fictional sample companies.
            </p>

            <ul className="mt-5 space-y-2.5 text-xs text-slate-600 dark:text-slate-300">
              <li>Two sample businesses (PKR &amp; USD) to test tenant separation</li>
              <li>Unified customers, vendors, and dual-role business partners</li>
              <li>Products &amp; services with similarity warnings and tax configs</li>
              <li>Zero connection or risk to live production databases</li>
            </ul>
          </div>

          <div className="mt-8 space-y-3">
            <button
              type="button"
              onClick={onEnterDemo}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-900 dark:bg-slate-100 hover:bg-slate-800 dark:hover:bg-slate-200 px-4 py-2.5 text-sm font-medium text-white dark:text-slate-900 transition-colors"
            >
              Open Demo Workspace
              <ArrowRight className="h-4 w-4" />
            </button>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              <RotateCcw className="h-3.5 w-3.5 shrink-0" />
              Sample data can be reset anytime from Settings.
            </p>
          </div>
        </section>
      </div>
    </div>
  );
};
