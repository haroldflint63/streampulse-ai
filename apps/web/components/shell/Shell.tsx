'use client';
import { Menu, PanelLeftClose, PanelLeftOpen, Play, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { type ReactNode, useEffect, useState } from 'react';
import { buttonClass } from '../ui';
import { ModeBadge } from './ModeBadge';
import { NAV } from './nav';

function Mark() {
  return (
    <svg viewBox="0 0 28 28" width="26" height="26" aria-hidden="true">
      <rect width="28" height="28" rx="7" fill="#8b7cff" />
      <path
        d="M5 15h4l2.5-7 4 13L18 13h5"
        fill="none"
        stroke="#0b0c10"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Links({ small, onPick }: { small?: boolean; onPick?: () => void }) {
  const path = usePathname();
  return (
    <ul className="space-y-0.5">
      {NAV.map(({ href, label, icon: Icon }) => {
        const here =
          href === '/' ? path === '/' || path.startsWith('/watch') : path.startsWith(href);
        return (
          <li key={href}>
            <Link
              href={href}
              onClick={onPick}
              aria-current={here ? 'page' : undefined}
              title={small ? label : undefined}
              className={`flex min-h-10 items-center gap-3 rounded-lg px-3 text-sm transition ${
                here
                  ? 'bg-panel2 font-semibold text-ink'
                  : 'text-ink2 hover:bg-panel hover:text-ink'
              } ${small ? 'justify-center' : ''}`}
            >
              <Icon size={18} aria-hidden="true" className={here ? 'text-accent' : ''} />
              <span className={small ? 'sr-only' : ''}>{label}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const [small, setSmall] = useState(false);
  const [open, setOpen] = useState(false);
  // The editor needs the width.
  useEffect(() => setSmall(path.startsWith('/studio')), [path]);
  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [open]);

  return (
    <div className="flex min-h-screen">
      <a
        href="#main"
        className="sr-only z-50 rounded-lg bg-accent px-4 py-2 font-semibold text-bg focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Skip to the content
      </a>
      <aside
        className={`sticky top-0 hidden h-screen shrink-0 flex-col border-r border-line bg-bg lg:flex ${small ? 'w-16' : 'w-60'}`}
      >
        <Link
          href="/"
          className={`flex h-14 items-center gap-2.5 ${small ? 'justify-center' : 'px-4'}`}
        >
          <Mark />
          <span className={small ? 'sr-only' : 'text-[15px] font-semibold tracking-tight'}>
            StreamPulse AI
          </span>
        </Link>
        <nav aria-label="Main" className="flex-1 overflow-y-auto px-2 py-2">
          <Links small={small} />
        </nav>
        <button
          type="button"
          onClick={() => setSmall(!small)}
          aria-expanded={!small}
          className="m-2 flex min-h-10 items-center justify-center gap-2 rounded-lg text-[13px] text-ink2 hover:bg-panel hover:text-ink"
        >
          {small ? (
            <PanelLeftOpen size={18} aria-hidden="true" />
          ) : (
            <PanelLeftClose size={18} aria-hidden="true" />
          )}
          <span className={small ? 'sr-only' : ''}>
            {small ? 'Widen the menu' : 'Narrow the menu'}
          </span>
        </button>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-line bg-bg/95 px-3 backdrop-blur sm:px-6">
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-label="Open the menu"
            className="flex h-10 w-10 items-center justify-center rounded-lg text-ink2 hover:bg-panel hover:text-ink lg:hidden"
          >
            <Menu size={20} aria-hidden="true" />
          </button>
          <span className="truncate text-sm font-semibold lg:hidden">StreamPulse</span>
          <div className="ml-auto flex items-center gap-2">
            <ModeBadge />
            <a
              href="https://github.com/haroldflint63/streampulse-ai"
              className={`${buttonClass('quiet', true)} hidden sm:inline-flex`}
            >
              Source code
            </a>
            {!path.startsWith('/demo') && (
              <Link href="/demo" className={buttonClass('main', true)}>
                <Play size={14} fill="currentColor" aria-hidden="true" />
                <span className="hidden sm:inline">Run engineering demo</span>
                <span className="sm:hidden">Demo</span>
              </Link>
            )}
          </div>
        </header>
        <main id="main" className="min-w-0 flex-1">
          {children}
        </main>
        {!path.startsWith('/studio') && (
          <footer className="border-t border-line px-4 py-6 text-[13px] text-ink2 sm:px-6 lg:px-8">
            <div className="mx-auto flex max-w-[1280px] flex-wrap justify-between gap-x-8 gap-y-2">
              <p>
                Films: © Blender Foundation, Creative Commons Attribution. A portfolio project, not
                a streaming service.
              </p>
              <Link href="/architecture" className="hover:text-ink">
                How it works
              </Link>
            </div>
          </footer>
        )}
      </div>

      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <button
            type="button"
            aria-label="Close the menu"
            onClick={() => setOpen(false)}
            className="absolute inset-0 bg-black/70"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Menu"
            className="relative flex h-full w-72 max-w-[85vw] flex-col border-r border-line bg-bg p-2"
          >
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close"
              className="ml-auto flex h-10 w-10 items-center justify-center rounded-lg text-ink2 hover:bg-panel"
            >
              <X size={20} aria-hidden="true" />
            </button>
            <nav aria-label="Main">
              <Links onPick={() => setOpen(false)} />
            </nav>
          </div>
        </div>
      )}
    </div>
  );
}
