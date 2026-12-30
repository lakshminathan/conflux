import type { ConnectorRegistry } from '../contracts.ts';
import { bigquery } from './bigquery.ts';
import { file } from './file.ts';
import { kafka } from './kafka.ts';
import { mysql } from './mysql.ts';
import { postgres } from './postgres.ts';
import { rest } from './rest.ts';
import { simulator } from './simulator.ts';

// Driver packages are imported lazily inside each connector, so loading the registry is cheap.
export const connectors: ConnectorRegistry = { kafka, postgres, mysql, rest, bigquery, file, simulator };
