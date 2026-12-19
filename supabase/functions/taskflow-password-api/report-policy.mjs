import { AccessError, requireAdmin } from './policy.mjs';

export function reportArguments(body, user) {
  requireAdmin(user);
  const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  if (!validDate(body.from) || !validDate(body.to) || body.from > body.to) throw new AccessError('Choose a valid From and To date.', 400);
  if (!['activity', 'no_update'].includes(body.kind)) throw new AccessError('Choose a report type.', 400);
  const offset = body.offset ?? 0, limit = body.limit ?? 50;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 500) throw new AccessError('Invalid report page.', 400);
  if (body.include_closed !== undefined && typeof body.include_closed !== 'boolean') throw new AccessError('Invalid task filter.', 400);
  if (body.as_of !== undefined && body.as_of !== null && (typeof body.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}T[0-9:.]+(?:Z|[+-]\d{2}:\d{2})$/.test(body.as_of) || !Number.isFinite(Date.parse(body.as_of)))) throw new AccessError('Invalid report snapshot.', 400);
  return { p_from: body.from, p_to: body.to, p_kind: body.kind, p_offset: offset, p_limit: limit, p_include_closed: body.include_closed ?? true, p_as_of: body.as_of ?? null };
}
