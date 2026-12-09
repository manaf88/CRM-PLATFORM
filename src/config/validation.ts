import * as Joi from 'joi';

export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'test', 'staging', 'production')
    .default('development'),

  PORT: Joi.number().default(3000),

  DATABASE_HOST: Joi.string().required(),
  DATABASE_PORT: Joi.number().default(5432),
  DATABASE_NAME: Joi.string().required(),
  DATABASE_USER: Joi.string().required(),
  DATABASE_PASSWORD: Joi.string().required(),

  JWT_ACCESS_SECRET: Joi.string().min(32).required(),
  JWT_REFRESH_SECRET: Joi.string().min(32).required(),
  JWT_ACCESS_EXPIRES_IN: Joi.string().default('15m'),
  JWT_REFRESH_EXPIRES_IN: Joi.string().default('30d'),
  REFRESH_TOKEN_COOKIE_NAME: Joi.string().default('refresh_token'),

  REDIS_HOST: Joi.string().required(),
  REDIS_PORT: Joi.number().default(6379),

  // D-1: `required` makes mixed staff/client accounts send X-Workspace-Context.
  WORKSPACE_CONTEXT_ENFORCEMENT: Joi.string()
    .valid('optional', 'required')
    .default('optional'),

  // Business timezone of the financial months. Pending confirmation.
  FINANCE_TIMEZONE: Joi.string().optional(),

  AI_PROVIDER: Joi.string().valid('mock', 'openai').default('mock'),
  AI_API_KEY: Joi.when('AI_PROVIDER', {
    is: 'openai',
    then: Joi.string().required(),
    otherwise: Joi.string().allow('').optional(),
  }),

  AI_MODEL: Joi.string().default('gpt-4.1-mini'),
  S3_ENDPOINT: Joi.string().uri().required(),
  S3_ACCESS_KEY: Joi.string().required(),
  S3_SECRET_KEY: Joi.string().required(),
  S3_BUCKET: Joi.string().required(),
  S3_REGION: Joi.string().default('us-east-1'),
  S3_FORCE_PATH_STYLE: Joi.boolean().default(true),

  FRONTEND_URL: Joi.string().uri().required(),

  // First platform administrator, created on boot when it does not exist yet.
  // Without this nobody could sign in, since sign-up is admin-only.
  // tlds disabled so internal domains such as admin@solutions.local are allowed.
  BOOTSTRAP_ADMIN_EMAIL: Joi.string()
    .email({ tlds: { allow: false } })
    .optional(),
  BOOTSTRAP_ADMIN_PASSWORD: Joi.string().min(12).optional(),
  BOOTSTRAP_ADMIN_NAME: Joi.string().min(2).max(120).default('Solutions Admin'),

  // Admin dashboard. All optional — the dashboard has working defaults, so an
  // existing deployment needs no new environment variables.
  DASHBOARD_TIMEZONE: Joi.string().default('Asia/Amman'),
  APPROVAL_SLA_WARNING_HOURS: Joi.number().min(1).default(24),
  APPROVAL_SLA_CRITICAL_HOURS: Joi.number().min(1).default(48),
  CHANGES_REQUESTED_STALE_HOURS: Joi.number().min(1).default(24),

  // Outgoing mail. All optional: with no SMTP_HOST the API writes each message
  // to the log instead of sending it, so password resets and the daily digest
  // still work end to end on a server with no relay.
  SMTP_HOST: Joi.string().optional(),
  SMTP_PORT: Joi.number().default(587),
  SMTP_SECURE: Joi.boolean().default(false),
  SMTP_USER: Joi.string().optional(),
  SMTP_PASSWORD: Joi.string().optional(),
  MAIL_FROM: Joi.string().default('Solutions Platform <no-reply@localhost>'),

  // Proxies in front of the API — 1 behind a single nginx. Unset means the
  // client address is taken from the TCP connection.
  TRUST_PROXY: Joi.string().optional(),

  // Daily digest send hour, in DASHBOARD_TIMEZONE.
  DIGEST_HOUR: Joi.number().min(0).max(23).default(8),
});
