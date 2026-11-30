/**
 * Lookup lists for the recording upload form (Day 3, C11): the ACTIVE call categories and
 * products/services of the signed-in user's organization (migration 006, decision 4).
 *
 * Read-only: SRS section 15 does not list managing these lists, and no approved permission
 * covers it, so there is no create or edit here. Every query runs in withTenantTransaction with
 * the authenticated tenant context (Row-Level Security); the explicit organization condition
 * repeats what RLS enforces. Rows are validated before they are returned.
 */
import { type AuthenticatedTenantContext, withTenantTransaction } from '../../database/connection.js';

/** At most this many items per list (no pagination, as for departments). */
export const MAX_LOOKUP_ITEMS = 500;

export const LIST_ACTIVE_CALL_CATEGORIES_SQL =
  'SELECT category_id AS id, category_name AS name FROM public.call_categories ' +
  "WHERE organization_id = $1 AND status = 'active' " +
  `ORDER BY lower(category_name), category_id LIMIT ${String(MAX_LOOKUP_ITEMS)}`;

export const LIST_ACTIVE_PRODUCT_SERVICES_SQL =
  'SELECT product_service_id AS id, product_service_name AS name FROM public.product_services ' +
  "WHERE organization_id = $1 AND status = 'active' " +
  `ORDER BY lower(product_service_name), product_service_id LIMIT ${String(MAX_LOOKUP_ITEMS)}`;

export interface LookupItem {
  readonly id: string;
  readonly name: string;
}

/** The database returned a row in an unexpected shape. Contains no row data. */
export class UnexpectedLookupRowError extends Error {
  constructor() {
    super('The list data could not be read.');
    this.name = 'UnexpectedLookupRowError';
  }
}

function toLookupItem(row: Readonly<Record<string, unknown>>): LookupItem {
  const id = row['id'];
  const name = row['name'];
  if (typeof id !== 'string' || !/^[1-9][0-9]{0,18}$/.test(id) || typeof name !== 'string') {
    throw new UnexpectedLookupRowError();
  }
  return { id, name };
}

async function listActive(context: AuthenticatedTenantContext, sql: string): Promise<LookupItem[]> {
  const rows = await withTenantTransaction(context, async (client) => {
    const result = await client.query(sql, [context.organizationId]);
    return result.rows;
  });
  return rows.map(toLookupItem);
}

export function listActiveCallCategories(context: AuthenticatedTenantContext): Promise<LookupItem[]> {
  return listActive(context, LIST_ACTIVE_CALL_CATEGORIES_SQL);
}

export function listActiveProductServices(context: AuthenticatedTenantContext): Promise<LookupItem[]> {
  return listActive(context, LIST_ACTIVE_PRODUCT_SERVICES_SQL);
}
