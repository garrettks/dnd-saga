import Redis from 'ioredis';

const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
  lazyConnect: true,
  enableOfflineQueue: false,
  maxRetriesPerRequest: 1,
});

redis.on('error', (err: Error) => {
  // Log but don't crash — Redis is for hot-path caching, not primary state
  console.error('Redis error:', err.message);
});

export default redis;
