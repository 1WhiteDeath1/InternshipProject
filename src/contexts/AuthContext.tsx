import React, { useState, useEffect, useCallback } from 'react';
import api, { setMemoryToken, getActiveToken } from '@/lib/api';
import { AuthContext, type User } from '@/contexts/auth-context';
import { clearWidgetCache } from '@/components/dashboard/board/dataCache';

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // Shared terminals, not personal devices: a session survives a refresh of
    // the same tab (sessionStorage), and survives closing the app only if the
    // user ticked "Remember me" at login (localStorage).
    const init = async () => {
      const token = getActiveToken();
      if (token) {
        try {
          const res = await api.get('/auth/me');
          setUser(res.data);
        } catch {
          localStorage.removeItem('token');
          localStorage.removeItem('user');
          setMemoryToken(null);
        }
      }
      setLoading(false);
    };
    init();
  }, []);

  const login = useCallback(async (username: string, password: string, rememberMe: boolean) => {
    const res = await api.post('/auth/login', { username, password });
    const { access_token, user: userData } = res.data;
    if (rememberMe) {
      localStorage.setItem('token', access_token);
      localStorage.setItem('user', JSON.stringify(userData));
    } else {
      setMemoryToken(access_token);
    }
    setUser(userData);
    return userData as User;
  }, []);

  const logout = useCallback(async () => {
    try { await api.post('/auth/logout'); } catch { /* token is cleared client-side regardless */ }
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    setMemoryToken(null);
    clearWidgetCache();
    setUser(null);
  }, []);

  return (
    <AuthContext.Provider value={{ user, login, logout, loading }}>
      {children}
    </AuthContext.Provider>
  );
}
