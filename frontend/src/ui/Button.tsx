import type { ButtonHTMLAttributes } from 'react'

type Tone = 'accent' | 'neutral' | 'danger'

const TONE: Record<Tone, string> = {
  accent: 'bg-accent text-on-accent border-transparent enabled:hover:opacity-85',
  neutral: 'bg-raised text-ink border-hairline enabled:hover:border-hairline-strong',
  danger: 'bg-raised text-bad border-hairline enabled:hover:border-hairline-strong',
}

export function Button({
  tone = 'neutral',
  ...button
}: { tone?: Tone } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...button}
      className={`rounded-ui border px-3 py-1.5 text-body transition-[opacity,border-color,scale]
                  disabled:opacity-40 ${TONE[tone]} ${button.className ?? ''}`}
      style={{ transitionDuration: 'var(--dur-fast)', ...button.style }}
    />
  )
}
