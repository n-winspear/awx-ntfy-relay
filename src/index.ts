import Fastify from 'fastify';
import { fetch } from 'undici';

// --- Config (env) ---
const PORT = Number(process.env.PORT || 3000);
const LOG_LEVEL = process.env.LOG_LEVEL || 'info';
const NTFY_BASE = process.env.NTFY_BASE || 'http://ntfy:80';
const NTFY_TOPIC = process.env.NTFY_TOPIC || 'awx';
const NTFY_USER = process.env.NTFY_USER || '';
const NTFY_PASS = process.env.NTFY_PASS || '';
const RELAY_TOKEN = process.env.RELAY_TOKEN || '';
const AWX_URL = process.env.AWX_URL || '';
const AWX_TOKEN = process.env.AWX_TOKEN || '';

const APP_VERSION = process.env.APP_VERSION || 'dev';
const GIT_SHA = process.env.GIT_SHA || 'unknown';
const BUILD_DATE = process.env.BUILD_DATE || '';

const app = Fastify({
  logger: {
    level: LOG_LEVEL,
  },
});

// Health endpoint
app.get('/health', async () => ({
  ok: true,
  version: APP_VERSION,
  sha: GIT_SHA,
}));

// --- Types ---
type AwxPayload = Record<string, any>;

interface AwxJobSummaryFields {
  job_template?: { id: number; name: string };
  project?: { id: number; name: string };
  inventory?: { id: number; name: string };
  created_by?: { id: number; username: string };
}

interface AwxJob {
  id: number;
  name: string;
  status: string;
  playbook?: string;
  inventory?: number | string;
  limit?: string;
  job_tags?: string;
  extra_vars?: Record<string, any>;
  summary_fields?: AwxJobSummaryFields;
}

type SurveyVars = {
  app_action?: string;
  stack_name?: string;
  target_host?: string;
};

// --- Helpers ---
const cap = (s = '') => s.charAt(0).toUpperCase() + s.slice(1);
const capWords = (s = '') => s.replace(/\b[a-z]/g, (m) => m.toUpperCase());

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

function toForms(actionRaw = ''): { past: string; gerund: string } {
  const key = actionRaw.trim().toLowerCase();
  if (irregular[key]) return irregular[key];
  const base = cap(key);
  const endsE = /e$/i.test(base);
  const past = endsE ? `${base}d` : `${base}ed`;
  const gerund = endsE ? `${base.slice(0, -1)}ing` : `${base}ing`;
  return { past, gerund };
}

async function fetchAwxJob(jobId: number): Promise<AwxJob | null> {
  if (!AWX_URL || !AWX_TOKEN || !jobId) return null;
  const url = `${AWX_URL.replace(/\/+$/, '')}/api/v2/jobs/${jobId}/`;
  const r = await fetch(url, {
    headers: { Authorization: `Bearer ${AWX_TOKEN}` },
  });
  if (!r.ok) return null;
  const data = (await r.json()) as unknown;
  if (!data || typeof (data as any).id !== 'number') return null;
  return data as AwxJob;
}

function pluckSurveyVars(extra: unknown): SurveyVars {
  let e: any = {};
  try {
    if (typeof extra === 'string') {
      e = JSON.parse(extra); // <-- NEW: handle stringified extra_vars
    } else if (extra && typeof extra === 'object') {
      e = extra as Record<string, any>;
    }
  } catch (err) {
    app.log.warn({ err }, 'Failed to parse extra_vars');
  }

  return {
    app_action: e?.app_action,
    stack_name: e?.stack_name,
    target_host: e?.target_host,
  };
}

function buildTitle(
  statusRaw = '',
  actionRaw = '',
  stack = '',
  host = ''
): string {
  const status = String(statusRaw).toLowerCase();
  const { past, gerund } = toForms(actionRaw || 'Task');
  const S = capWords(stack) || 'Stack';
  const H = host ? ` on ${capWords(host)}` : '';
  if (status === 'successful' || status === 'success')
    return `Successfully ${past} ${S}${H}`.trim();
  if (status === 'failed' || status === 'error')
    return `Failed ${gerund} ${S}${H}`.trim();
  return `${cap(status)} ${gerund} ${S}${H}`.trim();
}

function buildNtfyHeaders(p: Record<string, any>): Record<string, string> {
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
  if (p.url) hdrs.Click = String(p.url);
  return hdrs;
}

function buildBody(p: AwxPayload): string {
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

// --- Route ---
app.post('/publish', async (req, res) => {
  try {
    // Simple token auth
    if (RELAY_TOKEN) {
      const token = String((req.headers['x-token'] ?? '') as string);
      if (token !== RELAY_TOKEN)
        return res.status(401).send({ error: 'unauthorized' });
    }

    // Parse body safely
    let payload: AwxPayload = {};
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    if (typeof req.body === 'string') {
      try {
        payload = JSON.parse(req.body);
      } catch {
        payload = { message: req.body };
      }
    } else if (ct.includes('application/json')) {
      payload = (req.body as any) ?? {};
    } else {
      payload = { message: String(req.body ?? '') };
    }

    app.log.debug({ headers: req.headers, payload }, 'Parsed incoming payload');

    // Enrich from AWX if survey fields are missing
    try {
      const needsAction = !payload.app_action;
      const needsStack = !payload.stack_name;
      const needsHost = !payload.target_host;
      const jobId = Number(payload.id || payload.job?.id || 0);

      if ((needsAction || needsStack || needsHost) && jobId) {
        app.log.debug({ jobId }, 'Enrichment: checking AWX for job');
        const job = await fetchAwxJob(jobId);
        if (job) {
          app.log.debug({ job }, 'Fetched AWX job');
          const fromExtra = pluckSurveyVars(job.extra_vars);
          app.log.debug({ fromExtra }, 'Survey vars extracted');
          payload.app_action = payload.app_action || fromExtra.app_action;
          payload.stack_name = payload.stack_name || fromExtra.stack_name;
          payload.target_host = payload.target_host || fromExtra.target_host;

          payload.playbook = payload.playbook || job.playbook;
          payload.inventory =
            payload.inventory ||
            job.summary_fields?.inventory?.name ||
            (typeof job.inventory === 'number'
              ? String(job.inventory)
              : job.inventory);

          payload.template_name =
            payload.template_name ||
            job.summary_fields?.job_template?.name ||
            job.name;

          payload.limit = payload.limit || job.limit;
        } else {
          app.log.warn({ jobId }, 'No job found or AWX fetch failed');
        }
      }
    } catch (e) {
      req.log.warn({ err: String(e) }, 'AWX enrich skipped');
    }

    // Publish to NTFY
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
      ntfyHeaders.Authorization = `Basic ${b64}`;
    }

    const body = buildBody(payload);

    app.log.debug(
      {
        topic,
        target,
        ntfyHeaders,
        bodyPreview: body.substring(0, 200),
      },
      'Publishing to NTFY'
    );

    const r = await fetch(target, {
      method: 'POST',
      headers: ntfyHeaders,
      body,
    });

    if (!r.ok) {
      const text = await r.text();
      app.log.error({ status: r.status, text }, 'NTFY publish failed');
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

// --- Startup ---
app.listen({ port: PORT, host: '0.0.0.0' }).then(() => {
  app.log.info(
    `awx-ntfy-relay v${APP_VERSION} (${GIT_SHA}) built ${BUILD_DATE}`
  );
  app.log.info(`relay listening on :${PORT}`);
});
