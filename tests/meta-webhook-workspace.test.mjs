import assert from 'node:assert/strict';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';

const code = stripTypeScriptTypes(readFileSync(new URL('../app/api/webhooks/meta/route.ts', import.meta.url), 'utf8'))
  .replace(/^import [^\r\n]*\r?\n/gm, '')
  .replace(/^export /gm, '');
const fixtureSecret = 'synthetic-webhook-secret';
const config = {
  META_APP_SECRET: fixtureSecret,
  META_VERIFY_TOKEN: 'synthetic-verify-token',
  META_WORKSPACE_ID: 'workspace',
  META_PAGE_ID: '101',
  META_INSTAGRAM_ACCOUNT_ID: '102',
  WHATSAPP_WABA_ID: '103',
  WHATSAPP_PHONE_NUMBER_ID: '104',
};

function harness(env = config) {
  const calls = [];
  const db = {
    from(table) {
      const query = {
        select() { return query; },
        eq(key, value) { calls.push([table, key, value]); return query; },
        maybeSingle() { return { data: { id: table === 'workspaces' ? config.META_WORKSPACE_ID : 'contact' } }; },
      };
      return query;
    },
    rpc(name, args) { calls.push([name, args]); return {}; },
  };
  const api = new Function(
    'process', 'createHmac', 'timingSafeEqual', 'supabaseAdmin', 'receiveSocialDM', 'toE164', 'metaInboundTime',
    `${code}\nreturn { GET, POST };`,
  )({ env }, createHmac, timingSafeEqual, () => db, (...args) => calls.push(['dm', ...args]), phone => phone, () => '2026-12-22T12:00:00.000Z');

  function post(payload, secret = fixtureSecret) {
    const body = JSON.stringify(payload);
    const signature = createHmac('sha256', secret).update(body).digest('hex');
    return api.POST(new Request('https://example.test/api/webhooks/meta', {
      method: 'POST', headers: { 'x-hub-signature-256': `sha256=${signature}` }, body,
    }));
  }
  return { ...api, calls, post };
}

test('signed messages reach only the configured workspace and Page or Instagram account', async () => {
  const h = harness();
  const messaging = [{ sender: { id: 'sender' }, message: { text: 'Hello', mid: 'mid' } }];
  assert.equal((await h.post({ object: 'page', entry: [{ id: 'other', messaging }] })).status, 200);
  assert.equal((await h.post({ object: 'instagram', entry: [{ id: config.META_PAGE_ID, messaging }] })).status, 200);
  assert.equal((await h.post({ object: 'page', entry: [{ id: config.META_PAGE_ID, messaging }] }, 'wrong')).status, 403);
  assert.deepEqual(h.calls, []);

  await h.post({ object: 'instagram', entry: [{ id: config.META_INSTAGRAM_ACCOUNT_ID, messaging }] });
  assert.deepEqual(h.calls, [
    ['workspaces', 'id', config.META_WORKSPACE_ID],
    ['dm', config.META_WORKSPACE_ID, 'instagram', 'sender', 'Hello', 'mid'],
  ]);
});

test('WhatsApp still uses durable receipt processing only for the configured account and number', async () => {
  const h = harness();
  const envelope = (id, phone_number_id) => ({
    object: 'whatsapp_business_account', entry: [{ id, changes: [{ field: 'messages', value: {
      metadata: { phone_number_id }, messages: [{ from: '447700900000', id: 'wa-message', text: { body: 'STOP' } }],
    } }] }],
  });
  await h.post(envelope('other', config.WHATSAPP_PHONE_NUMBER_ID));
  assert.deepEqual(h.calls, []);
  await h.post(envelope(config.WHATSAPP_WABA_ID, 'other'));
  assert.deepEqual(h.calls, [['workspaces', 'id', config.META_WORKSPACE_ID]]);
  await h.post(envelope(config.WHATSAPP_WABA_ID, config.WHATSAPP_PHONE_NUMBER_ID));

  const recorded = h.calls.find(([name]) => name === 'record_meta_whatsapp_inbound');
  assert.equal(recorded[1].p_workspace, config.META_WORKSPACE_ID);
  assert.equal(recorded[1].p_stop, true);
  assert.deepEqual(h.calls.at(-1), ['process_marketing_reply_events', { p_limit: 20, p_workspace: config.META_WORKSPACE_ID }]);
});

test('unconfigured receiver neither accepts a blank challenge token nor writes signed events', async () => {
  const h = harness({ ...config, META_VERIFY_TOKEN: '', META_WORKSPACE_ID: '' });
  assert.equal(h.GET(new Request('https://example.test/api/webhooks/meta?hub.mode=subscribe&hub.verify_token=')).status, 403);
  await h.post({ object: 'page', entry: [{ id: config.META_PAGE_ID }] });
  assert.deepEqual(h.calls, []);
});
