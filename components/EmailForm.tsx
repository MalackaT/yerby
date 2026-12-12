'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

type Status = 'idle' | 'loading' | 'pending' | 'success' | 'error';

// The server accepts a form token only once it's 3 s old; small margin for latency.
const MIN_TOKEN_AGE_MS = 3_250;

// Cloudflare Turnstile is active only when its site key is configured.
const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
const TURNSTILE_WAIT_MS = 8_000;

type TurnstileApi = {
  render: (el: HTMLElement, options: Record<string, unknown>) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let turnstileScript: Promise<void> | null = null;
function loadTurnstile(): Promise<void> {
  if (!turnstileScript) {
    turnstileScript = new Promise<void>((resolve, reject) => {
      if (window.turnstile) return resolve();
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => {
        turnstileScript = null;
        reject(new Error('Turnstile failed to load'));
      };
      document.head.appendChild(script);
    });
  }
  return turnstileScript;
}

// Outcomes of the link in the confirmation email (see /api/confirm).
const CONFIRM_OUTCOMES: Record<string, { status: Status; message: string }> = {
  'potvrzeno=1': { status: 'success', message: 'Hotovo! E-mail je potvrzený a jsi na seznamu. 🌿' },
  'potvrzeni=neplatne': { status: 'error', message: 'Odkaz je neplatný nebo vypršel. Zaregistruj se prosím znovu.' },
  'potvrzeni=chyba': { status: 'error', message: 'Potvrzení se nepovedlo. Klikni prosím na odkaz v e-mailu znovu.' },
};

export default function EmailForm({ dark = false }: { dark?: boolean }) {
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState<Status>('idle');
  const [message, setMessage] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const trapRef = useRef<HTMLInputElement>(null);
  const tokenRef = useRef<{ value: string; at: number } | null>(null);
  const turnstileBoxRef = useRef<HTMLDivElement>(null);
  const turnstileIdRef = useRef<string | null>(null);
  const humanRef = useRef({ token: null as string | null, interactive: false, broken: false });

  const fetchToken = useCallback(async () => {
    try {
      const res = await fetch('/api/form-token', { cache: 'no-store' });
      const data: { token?: string } = await res.json();
      tokenRef.current = data.token ? { value: data.token, at: Date.now() } : null;
    } catch {
      tokenRef.current = null;
    }
  }, []);

  useEffect(() => {
    fetchToken();
  }, [fetchToken]);

  // Coming back from the confirmation link: show the outcome, then tidy the URL.
  useEffect(() => {
    const query = window.location.search.slice(1);
    const outcome = CONFIRM_OUTCOMES[query];
    if (!outcome) return;
    setStatus(outcome.status);
    setMessage(outcome.message);
    window.history.replaceState(null, '', window.location.pathname);
    if (outcome.status !== 'success') return;
    // Backstop for a server instance still caching the old count (5 s).
    const timer = setTimeout(() => window.dispatchEvent(new CustomEvent('yerby:refresh')), 6_000);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY) return;
    let cancelled = false;
    loadTurnstile()
      .then(() => {
        if (cancelled || !turnstileBoxRef.current || !window.turnstile) return;
        turnstileIdRef.current = window.turnstile.render(turnstileBoxRef.current, {
          sitekey: TURNSTILE_SITE_KEY,
          action: 'waitlist',
          theme: 'dark',
          language: 'cs',
          // Invisible unless Cloudflare needs the visitor to tick a box.
          appearance: 'interaction-only',
          callback: (token: string) => {
            humanRef.current = { token, interactive: false, broken: false };
          },
          'expired-callback': () => {
            humanRef.current.token = null;
          },
          'before-interactive-callback': () => {
            humanRef.current.interactive = true;
          },
          'error-callback': () => {
            humanRef.current.broken = true;
          },
        });
      })
      .catch(() => {
        humanRef.current.broken = true;
      });
    return () => {
      cancelled = true;
      if (turnstileIdRef.current) window.turnstile?.remove(turnstileIdRef.current);
      turnstileIdRef.current = null;
    };
  }, []);

  async function waitForHuman(): Promise<string | null> {
    const until = Date.now() + TURNSTILE_WAIT_MS;
    while (!humanRef.current.token && Date.now() < until) {
      if (humanRef.current.broken && !window.turnstile) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return humanRef.current.token;
  }

  // Turnstile tokens are single-use: get a fresh one for any next attempt.
  function resetHuman() {
    humanRef.current = { token: null, interactive: false, broken: false };
    if (turnstileIdRef.current) window.turnstile?.reset(turnstileIdRef.current);
  }

  async function post(turnstileToken: string | null) {
    if (!tokenRef.current) await fetchToken();
    // People rarely submit within 3 s of the page loading; if they do, the
    // loading dots just show a moment longer.
    const wait = tokenRef.current ? MIN_TOKEN_AGE_MS - (Date.now() - tokenRef.current.at) : 0;
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));

    return fetch('/api/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: email.trim(),
        token: tokenRef.current?.value,
        extra_note: trapRef.current?.value ?? '',
        turnstileToken: turnstileToken ?? undefined,
      }),
    });
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (status === 'loading') return;

    setStatus('loading');

    try {
      let turnstileToken: string | null = null;
      if (TURNSTILE_SITE_KEY) {
        turnstileToken = await waitForHuman();
        if (!turnstileToken) {
          const { interactive, broken } = humanRef.current;
          setStatus('error');
          setMessage(
            broken && !interactive
              ? 'Ověření, že nejste robot, se nepodařilo načíst. Obnovte prosím stránku nebo vypněte blokování obsahu.'
              : interactive
                ? 'Potvrďte prosím pod tlačítkem, že nejste robot, a zkuste to znovu.'
                : 'Ještě vás ověřujeme – zkuste to prosím za pár vteřin znovu.',
          );
          return;
        }
      }

      let res = await post(turnstileToken);
      if (res.status === 428) {
        // Form token missing, expired or from another network: get a fresh one, once.
        tokenRef.current = null;
        res = await post(turnstileToken);
      }

      const data: { message?: string; error?: string; alreadyExists?: boolean; pending?: boolean } =
        await res.json();

      if (res.ok) {
        if (turnstileIdRef.current) window.turnstile?.remove(turnstileIdRef.current);
        turnstileIdRef.current = null;
        setStatus(data.pending ? 'pending' : 'success');
        setMessage(data.message ?? 'Jsi na seznamu. Sleduj nás!');
        setEmail('');
        // Only a signup that is already on the list moves the counter; a
        // pending one counts once its email is confirmed.
        if (!data.alreadyExists && !data.pending) {
          window.dispatchEvent(new CustomEvent('yerby:signup'));
        }
      } else {
        if (TURNSTILE_SITE_KEY) resetHuman();
        setStatus('error');
        setMessage(data.error ?? 'Něco se pokazilo. Zkuste to prosím znovu.');
        inputRef.current?.focus();
      }
    } catch {
      if (TURNSTILE_SITE_KEY) resetHuman();
      setStatus('error');
      setMessage('Připojení selhalo. Zkuste to prosím znovu.');
      inputRef.current?.focus();
    }
  }

  if (status === 'pending') {
    return (
      <div className="animate-fade-up py-2 text-center" role="status">
        <div className={[
          'inline-block max-w-sm rounded-2xl px-6 py-4',
          dark
            ? 'border border-white/20 bg-white/5'
            : 'bg-white border border-brand-border shadow-sm',
        ].join(' ')}>
          <p className={`font-display font-bold text-base ${dark ? 'text-white' : 'text-brand-green'}`}>
            Skoro hotovo! 📩
          </p>
          <p className={`mt-1 font-sans text-sm leading-relaxed ${dark ? 'text-white/80' : 'text-brand-ink/80'}`}>
            {message}
          </p>
        </div>
      </div>
    );
  }

  if (status === 'success') {
    return (
      <div className="animate-fade-up py-3 text-center" role="status">
        <div className={[
          'inline-flex items-center gap-3 rounded-full px-6 py-3',
          dark
            ? 'border border-white/20 bg-white/5'
            : 'bg-white border border-brand-border shadow-sm',
        ].join(' ')}>
          <span className={`w-2 h-2 rounded-full shrink-0 ${dark ? 'bg-brand-green-pale' : 'bg-brand-green'}`} />
          <span className={`font-sans text-sm font-medium tracking-wide ${dark ? 'text-white' : 'text-brand-green'}`}>
            {message}
          </span>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} noValidate>
      {/* Trap field: hidden from people and screen readers, but form-filling
          bots tend to fill every input. A neutral name keeps browser autofill
          away from it. */}
      <div aria-hidden="true" className="absolute -left-[10000px] top-auto w-px h-px overflow-hidden">
        <label htmlFor="extra_note">Nevyplňujte toto pole</label>
        <input
          ref={trapRef}
          id="extra_note"
          name="extra_note"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          defaultValue=""
        />
      </div>

      <div className="flex flex-col sm:flex-row gap-2.5">

        <input
          ref={inputRef}
          type="email"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            if (status === 'error') setStatus('idle');
          }}
          placeholder="váš@email.cz"
          disabled={status === 'loading'}
          required
          autoComplete="email"
          spellCheck={false}
          aria-label="E-mailová adresa"
          className={[
            'flex-1 rounded-full px-5 py-3.5 outline-none font-sans text-sm',
            'transition-colors duration-200 disabled:opacity-50',
            dark
              ? 'bg-white border border-white text-brand-ink placeholder:text-gray-400 focus:border-brand-yellow focus:ring-2 focus:ring-brand-yellow/40'
              : 'bg-white border border-brand-border text-brand-ink placeholder:text-brand-faint focus:border-brand-green focus:ring-2 focus:ring-brand-green/10',
          ].join(' ')}
        />

        <button
          type="submit"
          disabled={status === 'loading'}
          className={[
            'rounded-full px-7 py-3.5 w-full sm:w-auto',
            'font-display font-bold text-sm tracking-wide',
            'transition-colors duration-200 disabled:opacity-60 disabled:cursor-not-allowed',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2',
            dark
              ? 'bg-brand-yellow text-brand-green-dark hover:bg-brand-yellow-light focus-visible:ring-brand-yellow focus-visible:ring-offset-brand-green-dark'
              : 'bg-brand-green text-white hover:bg-brand-green-dark focus-visible:ring-brand-green focus-visible:ring-offset-brand-cream',
          ].join(' ')}
        >
          {status === 'loading' ? <LoadingDots dark={dark} /> : 'Dej mi vědět'}
        </button>

      </div>

      {TURNSTILE_SITE_KEY && <div ref={turnstileBoxRef} className="flex justify-center" />}

      {status === 'error' && (
        <p className={`mt-3 text-center font-sans text-xs tracking-wide animate-fade-up ${dark ? 'text-red-300' : 'text-red-500'}`}>
          {message}
        </p>
      )}
    </form>
  );
}

function LoadingDots({ dark }: { dark: boolean }) {
  return (
    <span className="inline-flex gap-1 items-center h-5">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className={`block w-1.5 h-1.5 rounded-full animate-bounce ${dark ? 'bg-brand-green-dark' : 'bg-white'}`}
          style={{ animationDelay: `${i * 150}ms`, animationDuration: '0.8s' }}
        />
      ))}
    </span>
  );
}
