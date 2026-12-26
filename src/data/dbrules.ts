// What each property type offers in views: filter conditions and footer calculations.
// No Node imports, so the window can use it as well as the main process (query.ts re-exports it).
import type { Calculation, Condition, PropertyType } from './dbtypes.ts';

const DATE_LIKE: readonly PropertyType[] = ['date', 'created_time', 'last_edited_time'];

export function conditionsFor(type: PropertyType): Condition[] {
  switch (type) {
    case 'title':
    case 'text':
    case 'url':
    case 'email':
    case 'phone':
      return ['contains', 'not_contains', 'equals', 'not_equals', 'starts_with', 'ends_with', 'is_empty', 'is_not_empty'];
    case 'number':
      return ['equals', 'not_equals', 'gt', 'gte', 'lt', 'lte', 'is_empty', 'is_not_empty'];
    case 'unique_id':
      return ['equals', 'not_equals', 'gt', 'gte', 'lt', 'lte'];
    case 'select':
    case 'status':
      return ['equals', 'not_equals', 'is_empty', 'is_not_empty'];
    case 'multi_select':
      return ['contains', 'not_contains', 'is_empty', 'is_not_empty'];
    case 'checkbox':
      return ['equals', 'not_equals'];
    case 'date':
      return [
        'equals', 'before', 'after', 'on_or_before', 'on_or_after', 'past_week', 'past_month', 'past_year',
        'this_week', 'next_week', 'next_month', 'next_year', 'is_empty', 'is_not_empty',
      ];
    case 'created_time':
    case 'last_edited_time':
      return [
        'equals', 'before', 'after', 'on_or_before', 'on_or_after', 'past_week', 'past_month', 'past_year',
        'this_week', 'next_week', 'next_month', 'next_year',
      ];
    case 'files':
      return ['is_empty', 'is_not_empty'];
    default:
      return [];
  }
}

export function calculationsFor(type: PropertyType): Calculation[] {
  if (type === 'checkbox') return ['count_all', 'checked', 'unchecked', 'percent_checked', 'percent_unchecked'];
  const out: Calculation[] = ['count_all', 'count_values', 'count_unique', 'count_empty', 'count_not_empty', 'percent_empty', 'percent_not_empty'];
  if (type === 'number' || type === 'unique_id') out.push('sum', 'average', 'median', 'min', 'max', 'range');
  if (DATE_LIKE.includes(type)) out.push('earliest_date', 'latest_date', 'date_range');
  return out;
}

