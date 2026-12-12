import axios from 'axios';

const API_URL = import.meta.env.VITE_API_URL || '';

const api = axios.create({
  baseURL: `${API_URL}/api`,
  headers: { 'Content-Type': 'application/json' },
});

// "Remember me" unchecked: the token is kept for this tab only, in
// sessionStorage - never in localStorage. A refresh keeps you signed in;
// closing the tab or window (or opening a new one) signs you out, which is
// what shared desk PCs need.
const SESSION_KEY = 'token';
function readSessionToken(): string | null {
  try { return sessionStorage.getItem(SESSION_KEY); } catch { return null; }
}
let memoryToken: string | null = readSessionToken();
export function setMemoryToken(token: string | null) {
  memoryToken = token;
  try {
    if (token) sessionStorage.setItem(SESSION_KEY, token);
    else sessionStorage.removeItem(SESSION_KEY);
  } catch { /* storage blocked: the in-memory copy still works for this page */ }
}
/** The token this tab should use: its own session login first, then a remembered one. */
export function getActiveToken(): string | null {
  return memoryToken || localStorage.getItem('token');
}

/** A 403: this role simply isn't allowed that data, which is not a failure. */
export function isForbidden(err: unknown): boolean {
  return axios.isAxiosError(err) && err.response?.status === 403;
}

export function getErrorMessage(err: unknown, fallback = 'Something went wrong'): string {
  if (axios.isAxiosError(err)) {
    const detail = err.response?.data?.detail;
    if (typeof detail === 'string') return detail;
  }
  if (err instanceof Error) return err.message;
  return fallback;
}

api.interceptors.request.use((config) => {
  // memoryToken first: if *this* tab logged in this session (remember-me off),
  // that's the session this tab should use even if some other tab's
  // remember-me login has since written a different token to localStorage.
  // Only a tab with no login of its own falls back to the shared/remembered one.
  const token = getActiveToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) {
      const hasToken = getActiveToken();

      // Only clear storage and force a hard redirect if a token actually existed
      // (meaning an active session expired)
      if (hasToken) {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        setMemoryToken(null);
        window.location.href = '/login';
      }
    }
    return Promise.reject(error);
  }
);

export default api;
