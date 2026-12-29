import {
  Activity,
  BarChart3,
  Clapperboard,
  Flame,
  Gauge,
  type LucideIcon,
  MessageSquare,
  Scissors,
  Server,
  ShieldCheck,
  Waypoints,
} from 'lucide-react';

export const NAV: Array<{ href: string; label: string; short: string; icon: LucideIcon }> = [
  { href: '/', label: 'Discover', short: 'Discover', icon: Clapperboard },
  { href: '/live', label: 'Live Analytics', short: 'Live', icon: Activity },
  { href: '/intelligence', label: 'Viral Intelligence', short: 'Moments', icon: Flame },
  { href: '/studio', label: 'VFX Studio', short: 'Studio', icon: Waypoints },
  { href: '/highlights', label: 'Smart Highlights', short: 'Highlights', icon: Scissors },
  { href: '/quality-control', label: 'Quality Control', short: 'Quality', icon: ShieldCheck },
  { href: '/render-farm', label: 'Render Farm', short: 'Farm', icon: Server },
  { href: '/copilot', label: 'AI Copilot', short: 'Copilot', icon: MessageSquare },
  { href: '/architecture', label: 'Architecture', short: 'Design', icon: BarChart3 },
  { href: '/benchmarks', label: 'Engineering Benchmarks', short: 'Benchmarks', icon: Gauge },
];
