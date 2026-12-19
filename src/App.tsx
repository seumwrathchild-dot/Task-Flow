import React, { useState, useEffect, useCallback } from 'react';
import { UserProfile } from './types';
import { supabase, APP_VERSION, APP_VERSION_DATE } from './lib/supabase';
import { TasksView } from './components/TasksView';
import { TeamView } from './components/TeamView';
import { Modal, ModalConfig } from './components/Modal';
import { ToastContainer, ToastItem } from './components/Toast';

export default function App() {
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(() => {
    try {
      const saved = localStorage.getItem('tf_user');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });

  const [currentTab, setCurrentTab] = useState<'tasks' | 'team'>('tasks');
  const [members, setMembers] = useState<UserProfile[]>([]);

  // Login form state
  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  // Global modals and toasts
  const [modalConfig, setModalConfig] = useState<ModalConfig>({
    isOpen: false,
    title: '',
    onConfirm: () => {},
  });

  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const showToast = useCallback((message: string, type: 'success' | 'error' | 'info' = 'info') => {
    const id = Date.now().toString() + Math.random().toString();
    setToasts((prev) => [...prev, { id, message, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const dismissToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  const openModal = (config: ModalConfig) => {
    setModalConfig(config);
  };

  const closeModal = () => {
    setModalConfig((prev) => ({ ...prev, isOpen: false }));
  };

  // Load team members
  const loadMembers = async () => {
    try {
      const { data, error } = await supabase
        .from('tt_profiles')
        .select('id, name, login_id, role, created_at')
        .order('role')
        .order('name');
      if (error) throw error;
      setMembers(data || []);
    } catch (err: any) {
      console.error('Failed to load team profiles', err);
      showToast(err.message || 'Failed to load team profiles.', 'error');
    }
  };

  useEffect(() => {
    if (currentUser) {
      loadMembers();
    }
  }, [currentUser]);

  // Login handler
  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);

    const lid = loginId.trim();
    if (!lid || !password) {
      setLoginError('Enter your login ID and password.');
      return;
    }

    setIsLoggingIn(true);
    try {
      const { data, error } = await supabase.rpc('tt_verify_login', {
        p_login_id: lid,
        p_password: password,
      });

      if (error) {
        if (error.code === '42501') {
          setLoginError(
            'Database permission denied (42501). Your Supabase project has revoked anon access to tt_verify_login and the tt_* tables.'
          );
        } else {
          setLoginError(error.message || 'Login service error.');
        }
        return;
      }

      if (!data || !data.length) {
        setLoginError('Incorrect login ID or password.');
        return;
      }

      const user = data[0];
      setCurrentUser(user);
      localStorage.setItem('tf_user', JSON.stringify(user));
      showToast(`Welcome back, ${user.name}!`, 'success');
    } catch (err: any) {
      setLoginError(err.message || 'Login failed. Please check network connection.');
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleLogout = () => {
    localStorage.removeItem('tf_user');
    setCurrentUser(null);
    setCurrentTab('tasks');
    showToast('Signed out.', 'info');
  };

  // Render Login View if unauthenticated
  if (!currentUser) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6 bg-[radial-gradient(1100px_500px_at_50%_-10%,_#FFFDF8_0%,_#F4F2EC_62%)]">
        <div className="w-full max-w-sm bg-white border border-[#E6E2D9] rounded-2xl p-8 sm:p-9 shadow-xl space-y-5">
          <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-[#C1622E] to-[#9C4C22] flex items-center justify-center text-white text-xl font-bold shadow-md shadow-[#C1622E]/25">
            ✓
          </div>

          <div>
            <h1 className="text-2xl font-bold font-['Space_Grotesk'] text-[#1C1A17] tracking-tight">
              TaskFlow
            </h1>
            <p className="text-xs text-[#7A756C] mt-1">
              Sign in with the ID your admin gave you.
            </p>
          </div>

          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-[#4A4740] mb-1.5">
                Login ID
              </label>
              <input
                type="text"
                autoFocus
                value={loginId}
                onChange={(e) => setLoginId(e.target.value)}
                placeholder="Enter your login ID"
                className="w-full h-11 px-3.5 border border-[#E6E2D9] rounded-lg text-sm bg-white focus:outline-none focus:border-[#C1622E] focus:ring-2 focus:ring-[#C1622E]/15 transition-all"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#4A4740] mb-1.5">
                Password
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full h-11 px-3.5 border border-[#E6E2D9] rounded-lg text-sm bg-white focus:outline-none focus:border-[#C1622E] focus:ring-2 focus:ring-[#C1622E]/15 transition-all"
              />
            </div>

            {loginError && (
              <div className="p-3 text-xs bg-[#FDF0ED] border border-[#F2D5CE] text-[#B5432E] rounded-lg leading-relaxed">
                {loginError}
              </div>
            )}

            <button
              type="submit"
              disabled={isLoggingIn}
              className="w-full h-11 bg-[#C1622E] hover:bg-[#9C4C22] text-white font-semibold text-sm rounded-lg shadow-md shadow-[#C1622E]/25 active:translate-y-px transition-all disabled:opacity-60 cursor-pointer"
            >
              {isLoggingIn ? 'Signing in...' : 'Sign in'}
            </button>
          </form>
        </div>

        <ToastContainer toasts={toasts} onDismiss={dismissToast} />
      </div>
    );
  }

  // Authenticated Application Shell
  const isAdmin = currentUser.role === 'admin';

  return (
    <div className="min-h-screen bg-[#F4F2EC] flex flex-col md:flex-row text-[#1C1A17]">
      {/* Sidebar Navigation */}
      <aside className="w-full md:w-56 shrink-0 bg-[#1C1A17] p-5 flex flex-col md:sticky md:top-0 md:h-screen text-[#9B968C] z-30">
        <div className="flex items-center justify-between md:justify-start gap-2.5 pb-6 text-white font-['Space_Grotesk'] font-bold text-lg tracking-tight">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-[#C1622E] to-[#9C4C22] flex items-center justify-center text-white text-sm shadow-md shadow-[#C1622E]/30">
              ✓
            </div>
            <span>TaskFlow</span>
          </div>

          {/* Mobile signout button */}
          <button
            onClick={handleLogout}
            className="md:hidden text-xs text-[#9B968C] hover:text-white px-2 py-1 rounded border border-[#3C3934]"
          >
            Sign out
          </button>
        </div>

        {/* Nav Items */}
        <nav className="flex md:flex-col gap-1.5 overflow-x-auto md:overflow-visible pb-2 md:pb-0 grow">
          <button
            type="button"
            onClick={() => setCurrentTab('tasks')}
            className={`flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm transition-all whitespace-nowrap cursor-pointer ${
              currentTab === 'tasks'
                ? 'bg-[#2B2925] text-white font-semibold border-l-2 md:border-l-3 border-[#C1622E]'
                : 'hover:bg-[#2B2925] hover:text-[#E9E6DE]'
            }`}
          >
            <span>{isAdmin ? 'Dashboard' : 'My Tasks'}</span>
          </button>

          {isAdmin && (
            <button
              type="button"
              onClick={() => setCurrentTab('team')}
              className={`flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm transition-all whitespace-nowrap cursor-pointer ${
                currentTab === 'team'
                  ? 'bg-[#2B2925] text-white font-semibold border-l-2 md:border-l-3 border-[#C1622E]'
                  : 'hover:bg-[#2B2925] hover:text-[#E9E6DE]'
              }`}
            >
              <span>Team</span>
            </button>
          )}
        </nav>

        {/* User Badge & Footer */}
        <div className="hidden md:flex flex-col gap-2.5 pt-4 border-t border-[#322F2A] text-xs">
          <div>
            <div className="font-semibold text-[#F6F4EF]">{currentUser.name}</div>
            <div className="text-[11px] text-[#9B968C] capitalize">
              {currentUser.role === 'admin' ? 'Administrator' : 'Team Member'}
            </div>
          </div>
          <button
            onClick={handleLogout}
            className="w-full h-8 rounded-md border border-[#3C3934] hover:bg-[#2B2925] hover:text-white text-[#D8D4CA] text-xs font-medium transition-all"
          >
            Sign out
          </button>
          <div className="text-[10px] text-[#726E66] font-mono mt-1">
            {APP_VERSION} · {APP_VERSION_DATE}
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="grow p-4 sm:p-7 lg:p-9 overflow-y-auto min-w-0 max-w-7xl">
        {currentTab === 'tasks' ? (
          <TasksView
            currentUser={currentUser}
            members={members}
            openModal={openModal}
            showToast={showToast}
          />
        ) : (
          <TeamView
            currentUser={currentUser}
            members={members}
            onRefreshMembers={loadMembers}
            openModal={openModal}
            showToast={showToast}
          />
        )}
      </main>

      {/* Reusable in-app modal (replaces window.prompt/alert/confirm) */}
      <Modal config={modalConfig} onClose={closeModal} />

      {/* Toast notifications */}
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
