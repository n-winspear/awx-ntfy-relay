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

const app = Fastify({ logger: true });

app.get('/health', async () => ({ ok: true }));

type AwxPayload = Record<string, any>;

function buildNtfyHeaders(p: Record<string, any>) {
  const status = (p.status || p.job?.status || '').toString().toLowerCase();
  const success = status === 'successful' || status === 'success';
  const failed = status === 'failed' || status === 'error';

  const jobName = p.job_name || p.job?.name || p.template_name || 'AWX Job';
  const host = p.target_host || p.host || p.inventory || '';
  const action = (p.app_action || '').toString();
  const stack = (p.stack_name || '').toString();

  // Title without emoji (ASCII-safe)
  const titleCore = action
    ? action.toUpperCase()
    : (status || 'STATUS').toUpperCase();
  const title = [jobName, titleCore, host ? `on ${host}` : '']
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Tags: add emoji via tag-names supported by ntfy
  const tags: string[] = [
    success ? 'white_check_mark' : failed ? 'x' : '', // emoji tag
    'awx',
    status || 'unknown',
    stack || '',
    action || '',
  ].filter(Boolean);

  const hdrs: Record<string, string> = {
    Title: title,
    Priority: failed ? 'high' : success ? 'default' : 'low',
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
  app.log.info(`relay listening on :${PORT}`);
});
