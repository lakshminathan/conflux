import { randomUUID } from 'node:crypto';
import type { Row } from '@conflux/shared';
import type { Connector, SourceReadContext, SourceReadResult } from '../contracts.ts';
import { bool, clampLimit, errMsg, runTest, str, withTimeout } from './util.ts';

type KafkaLib = typeof import('kafkajs');

const IDLE_MS = 2500;
const JOIN_TIMEOUT_MS = 15000;
const MAX_READ_MS = 30000;

async function lib(): Promise<KafkaLib> {
  const mod = await import('kafkajs');
  return ((mod as { default?: KafkaLib }).default ?? mod) as KafkaLib;
}

async function createClient(config: Record<string, unknown>, retries: number) {
  const { Kafka, logLevel } = await lib();
  const brokers = str(config.brokers)
    .split(',')
    .map((b) => b.trim())
    .filter(Boolean);
  if (brokers.length === 0) throw new Error('No brokers configured — enter at least one host:port');
  const mechanism = str(config.saslMechanism, 'none').toLowerCase();
  let sasl: import('kafkajs').SASLOptions | undefined;
  if (mechanism !== 'none') {
    if (!['plain', 'scram-sha-256', 'scram-sha-512'].includes(mechanism)) throw new Error(`Unsupported SASL mechanism "${mechanism}"`);
    sasl = {
      mechanism: mechanism as 'plain' | 'scram-sha-256' | 'scram-sha-512',
      username: str(config.username),
      password: config.password === null || config.password === undefined ? '' : String(config.password),
    } as import('kafkajs').SASLOptions;
  }
  return new Kafka({
    clientId: str(config.clientId, 'conflux'),
    brokers,
    ssl: bool(config.ssl),
    sasl,
    logLevel: logLevel.NOTHING,
    connectionTimeout: 6000,
    requestTimeout: 10000,
    retry: { retries, initialRetryTime: 200 },
  });
}

function decode(value: Buffer | null, format: string): Row {
  if (value === null) return { value: null };
  const text = value.toString('utf8');
  if (format !== 'json') return { value: text };
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) return parsed as Row;
    return { value: parsed };
  } catch {
    return { value: text, _parse_error: 'Message value is not valid JSON' };
  }
}

async function read(ctx: SourceReadContext): Promise<SourceReadResult> {
  const topic = str(ctx.options.topic);
  if (!topic) throw new Error('Kafka source needs a topic');
  const format = str(ctx.options.format, 'json').toLowerCase();
  const startFrom = str(ctx.options.startFrom, 'earliest').toLowerCase();
  const limit = clampLimit(ctx.limit);
  const kafka = await createClient(ctx.config, 2);
  const admin = kafka.admin();
  await admin.connect();
  const groupId = `conflux-read-${randomUUID()}`;
  let consumer: import('kafkajs').Consumer | undefined;
  try {
    const offsets = await admin.fetchTopicOffsets(topic);
    if (offsets.length === 0) throw new Error(`Topic "${topic}" has no partitions`);
    const saved = (!ctx.preview && ctx.cursor && typeof ctx.cursor === 'object' ? ctx.cursor : {}) as Record<string, unknown>;

    const next: Record<string, bigint> = {};
    const high: Record<string, bigint> = {};
    for (const o of offsets) {
      const lo = BigInt(o.low);
      const hi = BigInt(o.high);
      const p = String(o.partition);
      high[p] = hi;
      if (ctx.preview) {
        const tail = hi - BigInt(limit);
        next[p] = tail > lo ? tail : lo;
      } else if (saved[p] !== undefined && /^\d+$/.test(String(saved[p]))) {
        const c = BigInt(String(saved[p]));
        // A cursor outside [low, high] means retention moved on or the topic was recreated.
        next[p] = c < lo || c > hi ? lo : c;
      } else {
        next[p] = startFrom === 'latest' ? hi : lo;
      }
    }
    const cursorOf = (): Record<string, string> => Object.fromEntries(Object.entries(next).map(([p, o]) => [p, o.toString()]));
    const caughtUp = (): boolean => Object.keys(next).every((p) => next[p] >= high[p]);

    const rows: Row[] = [];
    if (!caughtUp()) {
      consumer = kafka.consumer({ groupId, maxWaitTimeInMs: 500, sessionTimeout: 30000, retry: { retries: 2 } });
      await consumer.connect();
      await consumer.subscribe({ topic, fromBeginning: true });
      let joinedAt = 0;
      let lastActivity = 0;
      let full = false;
      let crash: Error | undefined;
      consumer.on(consumer.events.GROUP_JOIN, () => {
        joinedAt = lastActivity = Date.now();
      });
      consumer.on(consumer.events.CRASH, (e) => {
        crash = e.payload.error;
      });
      await consumer.run({
        autoCommit: false,
        eachMessage: async ({ partition, message }) => {
          if (full) return;
          const p = String(partition);
          const offset = BigInt(message.offset);
          if (next[p] === undefined || offset < next[p]) return;
          rows.push({
            ...decode(message.value, format),
            _topic: topic,
            _partition: partition,
            _offset: Number.isSafeInteger(Number(offset)) ? Number(offset) : message.offset,
            _timestamp: new Date(Number(message.timestamp)).toISOString(),
            _key: message.key ? message.key.toString('utf8') : null,
          });
          next[p] = offset + 1n;
          lastActivity = Date.now();
          if (rows.length >= limit) full = true;
        },
      });
      for (const p of Object.keys(next)) consumer.seek({ topic, partition: Number(p), offset: next[p].toString() });

      const started = Date.now();
      while (!full && !caughtUp()) {
        if (crash) throw crash;
        const now = Date.now();
        if (joinedAt === 0 && now - started > JOIN_TIMEOUT_MS) throw new Error(`Timed out joining a consumer group for topic "${topic}"`);
        if (joinedAt !== 0 && now - lastActivity > IDLE_MS) break;
        if (now - started > MAX_READ_MS) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      full = true;
    }
    return ctx.preview ? { rows } : { rows, cursor: cursorOf() };
  } finally {
    if (consumer) {
      await withTimeout(consumer.disconnect(), 5000, 'Kafka consumer disconnect').catch(() => {});
      // The read-only group never commits; removing it keeps the cluster's group list clean.
      await withTimeout(admin.deleteGroups([groupId]), 3000, 'Kafka group cleanup').catch(() => {});
    }
    await withTimeout(admin.disconnect(), 3000, 'Kafka admin disconnect').catch(() => {});
  }
}

export const kafka: Connector = {
  spec: {
    kind: 'kafka',
    label: 'Apache Kafka',
    description: 'Consume JSON or text messages from a Kafka topic, incrementally by partition offset.',
    category: 'stream',
    mode: 'stream',
    connectionFields: [
      {
        key: 'brokers',
        label: 'Bootstrap brokers',
        type: 'text',
        required: true,
        placeholder: 'broker-1:9092, broker-2:9092',
        help: 'Comma-separated host:port list.',
      },
      { key: 'clientId', label: 'Client ID', type: 'text', default: 'conflux', placeholder: 'conflux' },
      { key: 'ssl', label: 'Use TLS', type: 'boolean', default: false, help: 'Required by most managed Kafka services.' },
      {
        key: 'saslMechanism',
        label: 'SASL authentication',
        type: 'select',
        default: 'none',
        options: [
          { value: 'none', label: 'None' },
          { value: 'plain', label: 'PLAIN' },
          { value: 'scram-sha-256', label: 'SCRAM-SHA-256' },
          { value: 'scram-sha-512', label: 'SCRAM-SHA-512' },
        ],
      },
      { key: 'username', label: 'Username', type: 'text', help: 'SASL username or API key. Leave empty when SASL is off.' },
      { key: 'password', label: 'Password', type: 'password', secret: true, help: 'SASL password or API secret.' },
    ],
    sourceFields: [
      { key: 'topic', label: 'Topic', type: 'text', required: true, placeholder: 'vessel.positions.v1' },
      {
        key: 'format',
        label: 'Message format',
        type: 'select',
        default: 'json',
        options: [
          { value: 'json', label: 'JSON (object fields become columns)' },
          { value: 'text', label: 'Text (single "value" column)' },
        ],
        help: 'Every row also carries _topic, _partition, _offset, _timestamp and _key.',
      },
      {
        key: 'startFrom',
        label: 'Start from',
        type: 'select',
        default: 'earliest',
        options: [
          { value: 'earliest', label: 'Earliest retained message' },
          { value: 'latest', label: 'Only messages arriving after the first run' },
        ],
        help: 'Used on the first run only; afterwards each run continues from the last offset it read. Previews show the most recent messages.',
      },
    ],
  },

  test: (config) =>
    runTest('Kafka connection', async () => {
      const client = await createClient(config, 0);
      const admin = client.admin();
      try {
        await admin.connect();
        const [cluster, topics] = await Promise.all([admin.describeCluster(), admin.listTopics()]);
        const visible = topics.filter((t) => !t.startsWith('__')).length;
        return `Connected to ${cluster.brokers.length} broker${cluster.brokers.length === 1 ? '' : 's'}; ${visible} topic${visible === 1 ? '' : 's'} visible.`;
      } finally {
        admin.disconnect().catch(() => {});
      }
    }),

  async read(ctx) {
    try {
      return await read(ctx);
    } catch (e) {
      throw new Error(`Kafka: ${errMsg(e)}`);
    }
  },
};
