import { Component, useEffect, useId, useRef, type ButtonHTMLAttributes, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import type { Toast } from '../hooks';
import type { Tone } from '../types';

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

// ── Chip ─────────────────────────────────────────────────────

const chipTone: Record<Tone, string> = {
  good: 'bg-sage-tint text-sage-deep',
  warn: 'bg-terracotta-tint text-terracotta-deep',
  neutral: 'bg-well text-muted',
};

const dotTone: Record<Tone, string> = {
  good: 'bg-sage',
  warn: 'bg-terracotta',
  neutral: 'bg-muted-light',
};

export function Chip({ tone = 'neutral', children, dot = true, className }: { tone?: Tone; children: ReactNode; dot?: boolean; className?: string }) {
  return (
    <span className={cx('inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-2xs font-medium', chipTone[tone], className)}>
      {dot && <span aria-hidden className={cx('h-1.5 w-1.5 shrink-0 rounded-full', dotTone[tone])} />}
      {children}
    </span>
  );
}

// ── Button ───────────────────────────────────────────────────

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'quiet';

const buttonVariant: Record<ButtonVariant, string> = {
  primary: 'bg-ink text-white hover:bg-ink-hover disabled:bg-ink/40',
  secondary: 'border border-hairline bg-card text-ink hover:border-[#CBD3CC] hover:bg-canvas disabled:text-muted-light disabled:hover:bg-card',
  ghost: 'text-ink hover:bg-well disabled:text-muted-light disabled:hover:bg-transparent',
  quiet: 'bg-well text-ink hover:bg-[#E5E9E3] disabled:text-muted-light',
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: 'sm' | 'md';
  icon?: ReactNode;
}

export function Button({ variant = 'secondary', size = 'md', icon, className, children, type = 'button', ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-control font-medium transition-colors',
        size === 'sm' ? 'h-8 px-3 text-[13px]' : 'h-10 px-4 text-sm',
        buttonVariant[variant],
        className,
      )}
      {...rest}
    >
      {icon}
      {children}
    </button>
  );
}

// ── Panel header ─────────────────────────────────────────────

export function PanelHeader({ title, description, action, className }: { title: ReactNode; description?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cx('flex flex-wrap items-start justify-between gap-x-4 gap-y-2', className)}>
      <div className="min-w-0">
        <h2 className="section-title">{title}</h2>
        {description && <p className="mt-0.5 text-[13px] leading-5 text-muted">{description}</p>}
      </div>
      {action}
    </div>
  );
}

// ── Progress ─────────────────────────────────────────────────

export function Meter({ value, max, tone = 'good', label }: { value: number; max: number; tone?: Tone; label: string }) {
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={Math.round(value * 10) / 10}
      className="h-1.5 w-full overflow-hidden rounded-full bg-well"
    >
      <div
        className={cx('h-full rounded-full transition-[width] duration-500', tone === 'warn' ? 'bg-terracotta' : tone === 'good' ? 'bg-sage' : 'bg-muted-light')}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

// ── Modal ────────────────────────────────────────────────────

export function Modal({ open, onClose, title, description, children, footer, width = 'max-w-xl' }: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: string;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    returnFocus.current = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    const focusable = () =>
      Array.from(panel?.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])') ?? []).filter(
        (el) => !el.hasAttribute('disabled'),
      );
    focusable()[0]?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'Tab') {
        const items = focusable();
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      returnFocus.current?.focus();
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-6">
      <div className="ciq-fade absolute inset-0 bg-ink/25" onClick={onClose} aria-hidden />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={cx('ciq-pop relative flex max-h-[92vh] w-full flex-col rounded-t-panel border border-hairline bg-card shadow-overlay sm:rounded-panel', width)}
      >
        <div className="flex items-start justify-between gap-4 border-b border-hairline px-6 pb-4 pt-5">
          <div>
            <h2 id={titleId} className="text-lg font-semibold tracking-[-0.01em] text-ink">
              {title}
            </h2>
            {description && <p className="mt-1 text-[13px] leading-5 text-muted">{description}</p>}
          </div>
          <button type="button" onClick={onClose} className="-mr-2 rounded-control p-2 text-muted hover:bg-well hover:text-ink" aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <div className="overflow-y-auto px-6 py-5">{children}</div>
        {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-hairline px-6 py-4">{footer}</div>}
      </div>
    </div>
  );
}

// ── Toasts ───────────────────────────────────────────────────

export function Toasts({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: number) => void }) {
  return (
    <div role="status" aria-live="polite" className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-[min(380px,calc(100vw-2rem))] flex-col gap-2">
      {toasts.map((t) => {
        const Icon = t.tone === 'good' ? CheckCircle2 : t.tone === 'warn' ? AlertTriangle : Info;
        return (
          <div key={t.id} className="ciq-pop pointer-events-auto flex items-start gap-3 rounded-control border border-hairline bg-card px-4 py-3 shadow-menu">
            <Icon size={18} className={cx('mt-px shrink-0', t.tone === 'good' ? 'text-sage' : t.tone === 'warn' ? 'text-terracotta' : 'text-muted')} />
            <p className="flex-1 text-[13px] leading-5 text-ink">{t.message}</p>
            <button type="button" onClick={() => onDismiss(t.id)} className="-m-1 rounded p-1 text-muted-light hover:text-ink" aria-label="Dismiss">
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

// ── Slot boundary for swappable modules ──────────────────────

export class SlotBoundary extends Component<{ children: ReactNode; label: string }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[${this.props.label}]`, error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="panel flex min-h-[320px] flex-col items-center justify-center gap-3 p-8 text-center">
          <AlertTriangle className="text-terracotta" size={22} />
          <p className="text-sm font-medium text-ink">{this.props.label} stopped working</p>
          <p className="max-w-sm text-[13px] text-muted">{this.state.error.message}. The rest of the console still works.</p>
          <Button size="sm" onClick={() => this.setState({ error: null })}>
            Reload module
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}

export function LoadingPanel({ label, className }: { label: string; className?: string }) {
  return (
    <div className={cx('panel flex min-h-[160px] items-center justify-center p-6 text-[13px] text-muted', className)}>
      <span className="ciq-live-dot mr-2 h-1.5 w-1.5 rounded-full bg-sage" aria-hidden />
      {label}
    </div>
  );
}
