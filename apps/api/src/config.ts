import { z } from 'zod';

const flag = z.string().transform((v) => v.trim().toLowerCase() === 'true');
const whole = (lo: number, hi: number) => z.coerce.number().int().min(lo).max(hi);

const Env = z.object({
  PORT: whole(0, 65_535).default(8080),
  HOST: z.string().default('0.0.0.0'),
  WEB_ORIGIN: z.string().default('*'),
  REDIS_URL: z
    .string()
    .regex(/^(rediss?:\/\/.+)?$/, 'must start with redis:// or rediss://')
    .default(''),
  DATABASE_URL: z
    .string()
    .regex(/^(postgres(ql)?:\/\/.+)?$/, 'must start with postgres://')
    .default(''),
  DEMO_MODE: flag.default(true),
  DEMO_USERS: whole(1, 5_000).default(120),
  RATE_LIMIT_PER_MINUTE: whole(1, 1_000_000).default(600),
  TRUST_PROXY: flag.default(true),
});

export interface Config {
  port: number;
  host: string;
  /** Null allows any website. */
  origins: string[] | null;
  redisUrl: string;
  demo: boolean;
  demoUsers: number;
  rateLimit: number;
  trustProxy: boolean;
  env: NodeJS.ProcessEnv;
}

/** Reads the settings, and stops with a clear message if one is wrong. */
export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const given = Object.fromEntries(Object.entries(env).filter(([, v]) => v?.trim()));
  const parsed = Env.safeParse(given);
  if (!parsed.success) {
    const what = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Check your environment variables. ${what}`);
  }
  const e = parsed.data;
  return {
    port: e.PORT,
    host: e.HOST,
    origins: e.WEB_ORIGIN === '*' ? null : e.WEB_ORIGIN.split(',').map((s) => s.trim()),
    redisUrl: e.REDIS_URL,
    demo: e.DEMO_MODE,
    demoUsers: e.DEMO_USERS,
    rateLimit: e.RATE_LIMIT_PER_MINUTE,
    trustProxy: e.TRUST_PROXY,
    env,
  };
}
