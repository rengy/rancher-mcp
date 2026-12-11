import { z } from 'zod';

export const pageShape = {
  limit: z.number().int().min(1).max(200).default(100).describe('返回条数，1–200'),
  offset: z.number().int().min(0).default(0).describe('跳过条数'),
};

export interface Page<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  nextOffset: number | null;
}

export function paginate<T>(items: T[], limit = 100, offset = 0): Page<T> {
  const boundedLimit = Math.min(Math.max(limit, 1), 200);
  const boundedOffset = Math.max(offset, 0);
  const slice = items.slice(boundedOffset, boundedOffset + boundedLimit);
  const nextOffset = boundedOffset + slice.length;
  return {
    items: slice,
    total: items.length,
    limit: boundedLimit,
    offset: boundedOffset,
    hasMore: nextOffset < items.length,
    nextOffset: nextOffset < items.length ? nextOffset : null,
  };
}
