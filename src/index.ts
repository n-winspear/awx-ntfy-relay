import Fastify from 'fastify';
import { fetch } from 'undici';

// Config via env
const PORT = Number(process.env.PORT || 3000);
// Example: http://ntfy:80 (container name on same network) or https://ntfy.your-domain
const NTFY_BASE = process.env.NTFY_BASE || 'http://ntfy:80';
const NTFY_TOPIC = process.env.NTFY_TOPIC || 'awx';
const NTFY_USER = process.env.NTFY_USER || '';
const NTFY_PASS = process.env.NTFY_PASS || '';
const RELAY_TOKEN = process.env.RELAY_TOKEN || '';

// Build info
const APP_VERSION = process.env.APP_VERSION || 'dev';
const GIT_SHA = process.env.GIT_SHA || 'unknown';
const BUILD_DATE = process.env.BUILD_DATE || '';

const app = Fastify({ logger: true });

app.get('/health', async () => ({ ok: true }));

type AwxPayload = Record<string, any>;

// Helpers
function cap(s = '') {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function capWords(s = '') {
  return s.replace(/\b[a-z]/g, (m) => m.toUpperCase());
}

const irregular: Record<string, { past: string; gerund: string }> = {
  update: { past: 'Updated', gerund: 'Updating' },
  deploy: { past: 'Deployed', gerund: 'Deploying' },
  restart: { past: 'Restarted', gerund: 'Restarting' },
  teardown: { past: 'Tore Down', gerund: 'Tearing Down' },
  destroy: { past: 'Destroyed', gerund: 'Destroying' },
  bootstrap: { past: 'Bootstrapped', gerund: 'Bootstrapping' },
  reconcile: { past: 'Reconciled', gerund: 'Reconciling' },
  backup: { past: 'Backed Up', gerund: 'Backing Up' },
  restore: { past: 'Restored', gerund: 'Restoring' },
  install: { past: 'Installed', gerund: 'Installing' },
  upgrade: { past: 'Upgraded', gerund: 'Upgrading' },
};

function toForms(actionRaw = '') {
  const key = actionRaw.trim().toLowerCase();
  if (irregular[key]) return irregular[key];

  // naive fallback: “Xed” / “Xing”
  const base = cap(key);
  const endsE = /e$/i.test(base);
  const past = endsE ? `${base}d` : `${base}ed`;
  const ger = endsE ? `${base.slice(0, -1)}ing` : `${base}ing`;
  return { past, gerund: ger };
}

function buildTitle(statusRaw = '', actionRaw = '', stack = '', host = '') {
  const status = statusRaw.toLowerCase();
  const { past, gerund } = toForms(actionRaw || 'Task');

  const S = capWords(stack) || 'Stack';
  const H = host ? ` on ${capWords(host)}` : '';

  if (status === 'successful' || status === 'success') {
    return `Successfully ${past} ${S}${H}`.trim();
  }
  if (status === 'failed' || status === 'error') {
    return `Failed ${gerund} ${S}${H}`.trim();
  }
  // Running / pending / canceled, etc.
  return `${cap(status)} ${gerund} ${S}${H}`.trim();
}

function buildNtfyHeaders(p: Record<string, any>) {
  const status = (p.status || p.job?.status || '').toString();
  const action = (p.app_action || '').toString();
  const stack = (
    p.stack_name ||
    p.job_name ||
    p.template_name ||
    p.job?.name ||
    ''
  ).toString();
  const host = (p.target_host || p.inventory || '').toString();

  const title = buildTitle(status, action, stack, host);

  // Tags: add emoji names + context tags
  const tags: string[] = ['awx'];
  const s = status.toLowerCase();
  if (s === 'successful' || s === 'success') tags.push('white_check_mark');
  else if (s === 'failed' || s === 'error') tags.push('x');
  if (action) tags.push(action.toLowerCase());
  if (stack) tags.push(stack.toLowerCase());

  const hdrs: Record<string, string> = {
    Title: title,
    Priority:
      s === 'failed' || s === 'error'
        ? 'high'
        : s === 'successful'
        ? 'default'
        : 'low',
    Tags: tags.join(','),
  };
  if (p.url) hdrs['Click'] = String(p.url);

  return hdrs;
}
function buildBody(p: AwxPayload) {
  const lines: string[] = [];
  const status = p.status || p.job?.status;
  const jobId = p.id || p.job?.id;
  const template = p.template_name || p.job_template?.name || p.job?.name;
  const project = p.project || p.project_name || p.project?.name;
  const inv = p.inventory || p.inventory_name || p.inventory?.name;

  lines.push(
    `Status: ${status ?? 'unknown'}`,
    template ? `Template: ${template}` : '',
    project ? `Project: ${project}` : '',
    inv ? `Inventory: ${inv}` : '',
    jobId ? `Job ID: ${jobId}` : ''
  );
  if (p.stack_name) lines.push(`Stack: ${p.stack_name}`);
  if (p.app_action) lines.push(`Action: ${p.app_action}`);
  if (p.target_host) lines.push(`Target: ${p.target_host}`);
  if (p.started) lines.push(`Started: ${p.started}`);
  if (p.finished) lines.push(`Finished: ${p.finished}`);
  if (p.user || p.username) lines.push(`User: ${p.user || p.username}`);

  return lines.filter(Boolean).join('\n');
}

app.post('/publish', async (req, res) => {
  try {
    if (RELAY_TOKEN) {
      const token = String(req.headers['x-token'] || '');
      if (token !== RELAY_TOKEN) {
        return res.status(401).send({ error: 'unauthorized' });
      }
    }

    let payload: AwxPayload = {};
    if (typeof req.body === 'string') {
      try {
        payload = JSON.parse(req.body);
      } catch {
        payload = { message: req.body };
      }
    } else if (req.headers['content-type']?.includes('application/json')) {
      payload = (req.body as any) ?? {};
    } else {
      payload = { message: String(req.body ?? '') };
    }

    const topic = (payload.topic || NTFY_TOPIC).toString().trim();
    const target = `${NTFY_BASE.replace(/\/+$/, '')}/${encodeURIComponent(
      topic
    )}`;

    const ntfyHeaders: Record<string, string> = {
      'Content-Type': 'text/plain',
      ...buildNtfyHeaders(payload),
    };
    if (NTFY_USER && NTFY_PASS) {
      const b64 = Buffer.from(`${NTFY_USER}:${NTFY_PASS}`).toString('base64');
      ntfyHeaders['Authorization'] = `Basic ${b64}`;
    }

    const body = buildBody(payload);
    const r = await fetch(target, {
      method: 'POST',
      headers: ntfyHeaders,
      body,
    });

    if (!r.ok) {
      const text = await r.text();
      req.log.error({ status: r.status, text }, 'NTFY publish failed');
      return res
        .status(502)
        .send({ error: 'ntfy_failed', status: r.status, text });
    }

    return res.status(204).send();
  } catch (err: any) {
    req.log.error(err);
    return res.status(500).send({ error: 'relay_error', detail: err?.message });
  }
});

app.listen({ port: PORT, host: '0.0.0.0' }).then(() => {
  app.log.info(
    `awx-ntfy-relay v${APP_VERSION} (${GIT_SHA}) built ${BUILD_DATE}`
  );
  app.log.info(`relay listening on :${PORT}`);
});
