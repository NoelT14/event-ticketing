
export const cacheKeys = {
    eventsFirstPage: (): string => 'cache:events:list',
    eventDetail: (id: string): string => `cache:events:${id}`,
    eventMissing: (id: string): string => `cache:events:${id}:missing`,
} as const;
