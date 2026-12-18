import type { BlankitApi } from './client';
import { ApiError, type Actor, type ApiErrorBody, type CommandMeta } from './types';

/**
 * Client for the deployed API Gateway HTTP API.
 *
 * Endpoint contract (all JSON; the backend derives role and actor from the
 * bearer token, never from the body):
 *   GET  /v1/demo/actors                   seeded actors the demo can sign in as
 *   GET  /v1/board                         role-scoped dispatch board
 *   GET  /v1/surplus                       surplus popups for the calling shelter
 *   POST /v1/requests                      { draft, confirm }
 *   PUT  /v1/requests/{id}                 { draft, confirm, expectedVersion }
 *   POST /v1/requests/{id}/reconfirm       { expectedVersion }
 *   POST /v1/requests/{id}/cancel          { expectedVersion }
 *   POST /v1/requests/{id}/bulk-contact    {}
 *   POST /v1/surplus/{lotId}/claims        { quantity, fallbackOptIn }
 *   POST /v1/offers/{id}/accept|decline    { expectedVersion }
 *   POST /v1/volunteers/me/shift           { onShift }
 *   POST /v1/trips/{id}/advance            {}  (simulated movement)
 *   POST /v1/trips/{id}/checkout           { quantity, expectedRouteRevision, bulkContactConfirmed }
 *   POST /v1/trips/{id}/dropoff            { stopId, accepted, routeRevision }
 *   POST /v1/trips/{id}/checkin            { quantity }
 *   POST /v1/admin/reset                   hub token only
 * Every POST/PUT sends `Idempotency-Key`. Conflicts return 409 with { code, message, current }.
 */
export function createHttpApi(base: string, tokenFor: (actor: Actor) => string | undefined): BlankitApi {
  const root = base.replace(/\/$/, '');

  async function req<T>(actor: Actor | null, method: string, path: string, body?: unknown, meta?: CommandMeta): Promise<T> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = actor ? tokenFor(actor) : undefined;
    if (token) headers.Authorization = `Bearer ${token}`;
    if (meta) headers['Idempotency-Key'] = meta.idempotencyKey;
    const res = await fetch(`${root}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify({ ...(body as object), ...(meta?.expectedVersion !== undefined ? { expectedVersion: meta.expectedVersion } : {}) }) });
    const text = await res.text();
    const json = text ? JSON.parse(text) : undefined;
    if (!res.ok) {
      const b = (json ?? {}) as Partial<ApiErrorBody>;
      throw new ApiError({ status: (res.status as ApiErrorBody['status']) ?? 400, code: b.code ?? 'HTTP_ERROR', message: b.message ?? `Request failed (${res.status}).`, current: b.current });
    }
    return json as T;
  }

  return {
    mode: 'http',
    listActors: () => req(null, 'GET', '/v1/demo/actors'),
    getBoard: (a) => req(a, 'GET', '/v1/board'),
    getSurplus: (a) => req(a, 'GET', '/v1/surplus'),
    submitRequest: (a, i, m) => (i.requestId ? req(a, 'PUT', `/v1/requests/${i.requestId}`, { draft: i.draft, confirm: i.confirm }, m) : req(a, 'POST', '/v1/requests', { draft: i.draft, confirm: i.confirm }, m)),
    reconfirm: (a, id, m) => req(a, 'POST', `/v1/requests/${id}/reconfirm`, {}, m),
    cancelRequest: (a, id, m) => req(a, 'POST', `/v1/requests/${id}/cancel`, {}, m),
    claimSurplus: (a, i, m) => req(a, 'POST', `/v1/surplus/${i.lotId}/claims`, { quantity: i.quantity, fallbackOptIn: i.fallbackOptIn }, m),
    respond: (a, id, ans, m) => req(a, 'POST', `/v1/offers/${id}/${ans}`, {}, m),
    setShift: (a, onShift, m) => req(a, 'POST', '/v1/volunteers/me/shift', { onShift }, m),
    advance: (a, id, m) => req(a, 'POST', `/v1/trips/${id}/advance`, {}, m),
    confirmDropoff: (a, i, m) => req(a, 'POST', `/v1/trips/${i.tripId}/dropoff`, { stopId: i.stopId, accepted: i.accepted, routeRevision: i.routeRevision }, m),
    checkout: (a, i, m) => req(a, 'POST', `/v1/trips/${i.tripId}/checkout`, { quantity: i.quantity, expectedRouteRevision: i.expectedRouteRevision, bulkContactConfirmed: i.bulkContactConfirmed }, m),
    checkin: (a, i, m) => req(a, 'POST', `/v1/trips/${i.tripId}/checkin`, { quantity: i.quantity }, m),
    confirmBulkContact: (a, id, m) => req(a, 'POST', `/v1/requests/${id}/bulk-contact`, {}, m),
    demo: {
      reset: (a) => req(a, 'POST', '/v1/admin/reset', {}),
    },
  };
}
