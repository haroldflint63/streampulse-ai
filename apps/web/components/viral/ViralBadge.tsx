'use client';
import { motion } from 'framer-motion';
import { viralTier } from '../../lib/viralEngine';

interface Props {
  score: number;
  size?: 'sm' | 'md' | 'lg';
  pulsing?: boolean;
}

const TIER_STYLE: Record<ReturnType<typeof viralTier>, string> = {
  fire: 'bg-accent text-bg',
  hot: 'bg-warn text-bg',
  warm: 'bg-panel2 text-ink',
  cold: 'bg-panel2 text-ink2',
};

const TIER_LABEL: Record<ReturnType<typeof viralTier>, string> = {
  fire: 'Viral',
  hot: 'Hot',
  warm: 'Rising',
  cold: 'Steady',
};

export function ViralBadge({ score, size = 'md', pulsing = false }: Props) {
  const tier = viralTier(score);
  const px =
    size === 'lg'
      ? 'px-3.5 py-1.5 text-sm'
      : size === 'sm'
        ? 'px-2 py-0.5 text-xs'
        : 'px-2.5 py-1 text-xs';
  return (
    <motion.span
      key={tier}
      initial={{ scale: 0.92, opacity: 0.6 }}
      animate={{ scale: 1, opacity: 1 }}
      transition={{ type: 'spring', stiffness: 380, damping: 22 }}
      className={`relative inline-flex items-center gap-1.5 rounded-md ${TIER_STYLE[tier]} ${px} font-semibold`}
    >
      {pulsing && tier !== 'cold' && (
        <span className="relative flex h-1.5 w-1.5">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-white/70" />
          <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-white" />
        </span>
      )}
      <span className="tabular-nums">{score}</span>
      <span className="opacity-90">{TIER_LABEL[tier]}</span>
    </motion.span>
  );
}
