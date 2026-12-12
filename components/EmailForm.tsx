'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

type Status = 'idle' | 'loading' | 'success' | 'error';

// The server accepts a form token only once it's 3 s old; small margin for latency.
const MIN_TOKEN_AGE_MS = 3_250;

export default function EmailForm({ dark = false }: { dark?: boolean }) {
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState<Status>('idle');
  const [message, setMessage] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const trapRef = useRef<HTMLInputElement>(null);
  const tokenRef = useRef<{ value: string; at: number } | null>(null);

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

  async function post() {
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
      }),
    });
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (status === 'loading') return;

    setStatus('loading');

    try {
      let res = await post();
      if (res.status === 428) {
        // Token missing, expired or from another network: get a fresh one, once.
        tokenRef.current = null;
        res = await post();
      }

      const data: { message?: string; error?: string; alreadyExists?: boolean } =
        await res.json();

      if (res.ok) {
        setStatus('success');
        setMessage(data.message ?? 'Jsi na seznamu. Sleduj nás!');
        setEmail('');
        // Tick the counter down only for a genuinely new signup, so a repeat
        // submit of the same email doesn't wrongly decrement it.
        if (!data.alreadyExists) {
          window.dispatchEvent(new CustomEvent('yerby:signup'));
        }
      } else {
        setStatus('error');
        setMessage(data.error ?? 'Něco se pokazilo. Zkuste to prosím znovu.');
        inputRef.current?.focus();
      }
    } catch {
      setStatus('error');
      setMessage('Připojení selhalo. Zkuste to prosím znovu.');
      inputRef.current?.focus();
    }
  }

  if (status === 'success') {
    return (
      <div className="animate-fade-up py-3 text-center">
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
